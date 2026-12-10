import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net, { type AddressInfo, type LookupFunction } from "node:net";
import type { Duplex } from "node:stream";
import {
	BlockedEndpointError,
	isBlockedAddress,
} from "../../../../packages/backend/convex/platform/lib/fetch";
import { publicLookup } from "../../../../packages/backend/convex/platform/lib/nodeConnect";

// rclone resolves a destination's name itself, every time it runs, so the
// name can point somewhere else than on the day it was saved. A job that may
// reach public addresses only sends rclone through this proxy: with
// HTTP(S)_PROXY set, Go's HTTP client leaves the name to the proxy, and the
// proxy opens each upstream socket with the lookup that checks the address
// it connects to.

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");

// The lookup is skipped for an address literal.
const literalRefusal = (host: string) =>
	net.isIP(host) && isBlockedAddress(host)
		? new BlockedEndpointError(host)
		: null;

const statusOf = (error: Error) =>
	error instanceof BlockedEndpointError ? 403 : 502;

// An http:// endpoint: rclone sends the whole request to the proxy. The
// refusal is shaped like an S3 error so rclone prints its message.
const forward =
	(lookup: LookupFunction) =>
	(request: IncomingMessage, response: ServerResponse) => {
		const refuse = (error: Error) => {
			if (response.headersSent) return response.destroy();
			const message = error.message.replace(/[<>&]/g, " ");
			response
				.writeHead(statusOf(error), { "content-type": "application/xml" })
				.end(
					`<Error><Code>EndpointRefused</Code><Message>${message}</Message></Error>`,
				);
		};
		let target: URL;
		try {
			target = new URL(request.url ?? "");
		} catch {
			return refuse(new Error("Not a proxy request"));
		}
		const refusal =
			literalRefusal(hostOf(target)) ??
			(target.protocol === "http:" ? null : new Error("Not a proxy request"));
		if (refusal) return refuse(refusal);
		const upstream = http.request(
			target,
			{
				method: request.method,
				headers: request.headers,
				agent: false,
				lookup,
			},
			(answer) => {
				response.writeHead(answer.statusCode ?? 502, answer.headers);
				answer.pipe(response);
			},
		);
		upstream.on("error", refuse);
		request.pipe(upstream);
	};

// An https:// endpoint: rclone asks for a tunnel. Go reports the status
// text of a refused CONNECT as the error, so the reason goes there.
const tunnel =
	(lookup: LookupFunction) =>
	(request: IncomingMessage, client: Duplex, head: Buffer) => {
		const refuse = (error: Error) =>
			client.end(
				`HTTP/1.1 ${statusOf(error)} ${error.message.replace(/[^\x20-\x7e]+/g, " ")}\r\n\r\n`,
			);
		let target: URL;
		try {
			target = new URL(`http://${request.url}`);
		} catch {
			return refuse(new Error("Not a proxy request"));
		}
		const host = hostOf(target);
		const refusal = literalRefusal(host);
		if (refusal) return refuse(refusal);
		let open = false;
		const upstream = net.connect({
			host,
			port: Number(target.port) || 80,
			lookup,
		});
		upstream.once("connect", () => {
			open = true;
			client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			if (head.length > 0) upstream.write(head);
			upstream.pipe(client);
			client.pipe(upstream);
		});
		upstream.on("error", (error) => (open ? client.destroy() : refuse(error)));
		client.on("error", () => upstream.destroy());
		client.on("close", () => upstream.destroy());
	};

// Runs `run` with the URL of a proxy on the agent's loopback that reaches
// public addresses only, and stops the proxy afterwards.
export const withPublicOnlyProxy = async <T>(
	run: (proxyUrl: string) => Promise<T>,
	lookup: LookupFunction = publicLookup,
): Promise<T> => {
	const server = http
		.createServer(forward(lookup))
		.on("connect", tunnel(lookup));
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const { port } = server.address() as AddressInfo;
		return await run(`http://127.0.0.1:${port}`);
	} finally {
		server.closeAllConnections();
		server.close();
	}
};
