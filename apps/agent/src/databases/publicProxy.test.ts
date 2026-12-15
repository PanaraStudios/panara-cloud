import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LocalHost } from "../host/local";
import type { ExecOptions, Host } from "../host/types";
import { quote } from "../lib/shell";
import { withPublicOnlyProxy } from "./publicProxy";
import {
	type Destination,
	proxyEnv,
	rcloneEnv,
	remote,
	testConnection,
} from "./rclone";
import { runHostScript } from "./script";

const hasRclone = spawnSync("rclone", ["version"]).status === 0;

const answers = vi.hoisted(() => ({
	addresses: [] as { address: string; family: number }[],
}));

vi.mock("node:dns", async (original) => ({
	...(await original<typeof import("node:dns")>()),
	lookup: (
		_host: string,
		_options: unknown,
		callback: (error: Error | null, addresses: unknown) => void,
	) => callback(null, answers.addresses),
}));

// Resolves every name to this machine, as a public name pointing at a
// bucket would resolve to the bucket.
const toTarget: LookupFunction = (_host, options, callback) =>
	options.all
		? callback(null, [{ address: "127.0.0.1", family: 4 }])
		: callback(null, "127.0.0.1", 4);

let target: Server;
let port: number;
let served: string[];
let dir: string;

beforeEach(async () => {
	served = [];
	target = createServer((request, response) => {
		served.push(`${request.method} ${request.url}`);
		response.writeHead(200).end("bucket listing");
	});
	await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
	port = (target.address() as AddressInfo).port;
	dir = mkdtempSync(join(tmpdir(), "panara-cloud-proxy-"));
	answers.addresses = [{ address: "127.0.0.1", family: 4 }];
});

afterEach(async () => {
	target.closeAllConnections();
	await new Promise((resolve) => target.close(resolve));
	rmSync(dir, { recursive: true, force: true });
});

// A plain-HTTP request the way a client sends it to a proxy.
const viaProxy = (proxyUrl: string, url: string) =>
	new Promise<{ status?: number; body: string }>((resolve, reject) => {
		const proxy = new URL(proxyUrl);
		http
			.get({ host: proxy.hostname, port: proxy.port, path: url }, (answer) => {
				let body = "";
				answer.on("data", (chunk) => {
					body += chunk;
				});
				answer.on("end", () => resolve({ status: answer.statusCode, body }));
			})
			.on("error", reject);
	});

// A CONNECT tunnel, then one request through it.
const viaTunnel = (proxyUrl: string, authority: string) =>
	new Promise<{ status?: number; reason?: string; body: string }>(
		(resolve, reject) => {
			const proxy = new URL(proxyUrl);
			http
				.request({
					host: proxy.hostname,
					port: proxy.port,
					method: "CONNECT",
					path: authority,
				})
				.on("connect", (answer, socket) => {
					const opened = {
						status: answer.statusCode,
						reason: answer.statusMessage,
					};
					if (answer.statusCode !== 200) {
						socket.destroy();
						return resolve({ ...opened, body: "" });
					}
					let body = "";
					socket.on("data", (chunk) => {
						body += chunk;
					});
					socket.on("close", () => resolve({ ...opened, body }));
					socket.write(
						`GET /backups HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`,
					);
				})
				.on("error", reject)
				.end();
		},
	);

describe("the proxy rclone uses when a destination may reach public addresses only", () => {
	test("a name that now points inside the network is refused, with the reason", async () => {
		await withPublicOnlyProxy(async (proxyUrl) => {
			const plain = await viaProxy(
				proxyUrl,
				`http://s3.rebind.example.test:${port}/backups`,
			);
			expect(plain.status).toBe(403);
			expect(plain.body).toMatch(
				/<Message>s3\.rebind\.example\.test is on a private or internal network/,
			);
			const tunnelled = await viaTunnel(
				proxyUrl,
				`s3.rebind.example.test:${port}`,
			);
			expect(tunnelled.status).toBe(403);
			expect(tunnelled.reason).toMatch(
				/^s3\.rebind\.example\.test is on a private or internal network/,
			);
			for (const literal of [`127.0.0.1:${port}`, "169.254.169.254:80"]) {
				expect((await viaTunnel(proxyUrl, literal)).status).toBe(403);
				expect((await viaProxy(proxyUrl, `http://${literal}/`)).status).toBe(
					403,
				);
			}
		});
		expect(served).toEqual([]);
	});

	test("the connection goes to the address the lookup returned", async () => {
		await withPublicOnlyProxy(async (proxyUrl) => {
			expect(
				await viaProxy(
					proxyUrl,
					`http://minio.example.test:${port}/backups?x=1`,
				),
			).toEqual({ status: 200, body: "bucket listing" });
			const tunnelled = await viaTunnel(proxyUrl, `minio.example.test:${port}`);
			expect(tunnelled.status).toBe(200);
			expect(tunnelled.body).toContain("bucket listing");
		}, toTarget);
		expect(served).toEqual(["GET /backups?x=1", "GET /backups"]);
	});

	// rclone is replaced by a client that goes where HTTP_PROXY says, as Go's
	// HTTP client does, and connects directly without one.
	const hostWithRclone = (kind: Host["kind"]): Host => {
		const bin = join(dir, "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(
			join(bin, "rclone"),
			`#!/usr/bin/env node
const http = require("node:http");
const proxy = process.env.HTTP_PROXY;
if (!proxy || process.env.HTTPS_PROXY !== proxy || process.env.NO_PROXY !== "") {
	console.error("direct");
	process.exit(0);
}
const { hostname, port } = new URL(proxy);
http.get({ host: hostname, port, path: process.env.RCLONE_S3_ENDPOINT + "/backups" }, (answer) => {
	let body = "";
	answer.on("data", (chunk) => { body += chunk; });
	answer.on("end", () => { console.error(body); process.exit(answer.statusCode === 200 ? 0 : 1); });
});
`,
			{ mode: 0o755 },
		);
		const local = new LocalHost();
		const withStub = (command: string) =>
			`export PATH=${quote(bin)}:"$PATH"\n${command}`;
		return {
			...local,
			kind,
			label: local.label,
			exec: (command: string, options?: ExecOptions) =>
				local.exec(withStub(command), options),
		} as Host;
	};

	test("rclone runs through it on the panel host when the job says so, and only then", async () => {
		const destination = (publicOnly: boolean): Destination => ({
			accessKey: "access",
			secretAccessKey: "secret",
			bucket: "backups",
			region: "us-east-1",
			endpoint: `http://s3.rebind.example.test:${port}`,
			additionalFlags: [],
			publicOnly,
		});
		await expect(
			testConnection(hostWithRclone("local"), destination(true)),
		).rejects.toThrow(
			/s3\.rebind\.example\.test is on a private or internal network/,
		);
		expect(served).toEqual([]);
		const output: string[] = [];
		const onOutput = (text: string) => output.push(text);
		await testConnection(hostWithRclone("local"), destination(false), {
			onOutput,
		});
		await testConnection(hostWithRclone("ssh"), destination(true), {
			onOutput,
		});
		expect(output.join("").trim().split("\n")).toEqual(["direct", "direct"]);
	});

	// Go's HTTP client never sends "localhost" or a loopback address to the
	// proxy HTTP(S)_PROXY names, so only the real rclone shows what it does.
	test.skipIf(!hasRclone)(
		"rclone itself is refused a loopback endpoint and a redirect to one",
		async () => {
			const destination = (endpoint: string): Destination => ({
				accessKey: "access",
				secretAccessKey: "secret",
				bucket: "backups",
				region: "us-east-1",
				endpoint,
				additionalFlags: [],
				publicOnly: true,
			});
			for (const name of ["127.0.0.1", "localhost"]) {
				await expect(
					testConnection(
						new LocalHost(),
						destination(`http://${name}:${port}`),
					),
				).rejects.toThrow(/is on a private or internal network/);
			}

			const redirecting = createServer((_request, response) => {
				response
					.writeHead(307, { location: `http://127.0.0.1:${port}/backups` })
					.end();
			});
			await new Promise<void>((resolve) =>
				redirecting.listen(0, "127.0.0.1", resolve),
			);
			try {
				const { port: publicPort } = redirecting.address() as AddressInfo;
				const origin = destination(
					`http://s3.public.example.test:${publicPort}`,
				);
				await expect(
					withPublicOnlyProxy(
						(proxyUrl) =>
							runHostScript(
								new LocalHost(),
								`${rcloneEnv(origin)}\n${proxyEnv(proxyUrl)}\nrclone lsf --retries 1 --low-level-retries 1 ${remote(origin)}`,
							),
						toTarget,
					),
				).rejects.toThrow(/127\.0\.0\.1 is on a private or internal network/);
			} finally {
				redirecting.close();
			}
			expect(served).toEqual([]);
		},
		30_000,
	);
});
