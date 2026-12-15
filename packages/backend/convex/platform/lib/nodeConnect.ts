"use node";

import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import {
	brotliDecompressSync,
	gunzipSync,
	inflateRawSync,
	inflateSync,
} from "node:zlib";
import {
	BlockedEndpointError,
	isAllowedHost,
	isBlockedAddress,
	setPinnedConnect,
} from "./fetch";

// The lookup a socket is opened with. Every address the name resolves to is
// checked here and the socket connects to one of exactly these, so a name
// cannot give the check one address and the connection another.
export const publicLookup: LookupFunction = (hostname, options, callback) => {
	lookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error?.code === "ENOTFOUND" || (!error && addresses.length === 0)) {
			return callback(new BlockedEndpointError(hostname, true), []);
		}
		if (error) return callback(error, []);
		if (addresses.some(({ address }) => isBlockedAddress(address))) {
			return callback(new BlockedEndpointError(hostname), []);
		}
		const [first] = addresses;
		if (options.all || !first) return callback(null, addresses);
		callback(null, first.address, first.family);
	});
};

// For a client that takes an address instead of a lookup (nodemailer): where
// to connect for a target the guard accepted. A host the administrator
// allowed is left to the client to resolve.
export const checkedAddress = (target: URL): Promise<string> => {
	const host = target.hostname.replace(/^\[|\]$/g, "");
	if (isIP(host) || isAllowedHost(target)) return Promise.resolve(host);
	return new Promise((resolve, reject) => {
		publicLookup(host, {}, (error, address) =>
			error ? reject(error) : resolve(address as string),
		);
	});
};

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const BODILESS = new Set([204, 205, 304]);

// The most an answer may come to, as it arrives and again once decoded: the
// whole of it is held in memory, and nothing asked for here is near this.
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

const size = (bytes: number) =>
	bytes % (1024 * 1024) === 0
		? `${bytes / (1024 * 1024)} MB`
		: bytes % 1024 === 0
			? `${bytes / 1024} KB`
			: `${bytes} bytes`;

const tooLarge = (error: unknown) =>
	(error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE";

// "deflate" comes with a zlib header by the standard and without one from
// some servers. The first byte tells the two apart for what encoders write,
// not for every valid stream, so the other reading is tried before the
// answer is given up as undecodable.
const inflated = (data: Buffer, options: { maxOutputLength: number }) => {
	const [first, second] =
		((data[0] ?? 0) & 0x0f) === 0x08
			? [inflateSync, inflateRawSync]
			: [inflateRawSync, inflateSync];
	try {
		return first(data, options);
	} catch (error) {
		if (tooLarge(error)) throw error;
		return second(data, options);
	}
};

// fetch decodes a compressed answer itself; node:http hands over the bytes
// as they came, and some servers compress although the request never asked
// for it. The decoded size is limited, so a small answer cannot expand
// without bound. An answer that cannot be decoded is handed over as it is.
const decoded = (
	body: Buffer,
	contentEncoding: string | undefined,
	maxBytes: number,
): Buffer => {
	const codings = (contentEncoding ?? "")
		.split(",")
		.map((coding) => coding.trim().toLowerCase())
		.filter((coding) => coding && coding !== "identity");
	if (body.length === 0 || codings.length === 0) return body;
	const options = { maxOutputLength: maxBytes };
	let result = body;
	try {
		// The header lists the codings in the order they were applied.
		for (const coding of codings.reverse()) {
			if (coding === "gzip" || coding === "x-gzip") {
				result = gunzipSync(result, options);
			} else if (coding === "br") {
				result = brotliDecompressSync(result, options);
			} else if (coding === "deflate") {
				result = inflated(result, options);
			} else {
				return body;
			}
		}
	} catch (error) {
		if (tooLarge(error)) {
			throw new Error(
				`the answer is larger than ${size(maxBytes)} once decompressed`,
			);
		}
		return body;
	}
	return result;
};

// fetch cannot be given the address to connect to, so the request is made
// with node:http(s), whose socket takes the checked lookup. Redirects are
// never followed: the caller sees them (redirect: "manual") or they fail.
export const pinnedConnect = async (
	url: URL,
	init: RequestInit,
	allowInternal: boolean,
	maxBytes = MAX_ANSWER_BYTES,
): Promise<Response> => {
	const request = new Request(url, init);
	const body = request.body
		? Buffer.from(await request.arrayBuffer())
		: undefined;
	const signal = init.signal ?? undefined;
	return await new Promise<Response>((resolve, reject) => {
		const fail = (error: unknown) =>
			reject(signal?.aborted ? signal.reason : error);
		const outgoing = (url.protocol === "https:" ? https : http).request(
			url,
			{
				method: request.method,
				headers: Object.fromEntries(request.headers),
				// A pooled socket would skip the lookup.
				agent: false,
				signal,
				...(allowInternal ? {} : { lookup: publicLookup }),
			},
			(incoming) => {
				const status = incoming.statusCode ?? 0;
				if (init.redirect !== "manual" && REDIRECTS.has(status)) {
					incoming.destroy();
					return fail(new Error("unexpected redirect"));
				}
				const tooLargeAnswer = () =>
					new Error(`the answer is larger than ${size(maxBytes)}`);
				if (Number(incoming.headers["content-length"] ?? 0) > maxBytes) {
					incoming.destroy();
					return fail(tooLargeAnswer());
				}
				const chunks: Buffer[] = [];
				let received = 0;
				incoming.on("data", (chunk: Buffer) => {
					received += chunk.length;
					if (received > maxBytes) {
						// Ends the request: the rest is never read.
						incoming.destroy();
						return fail(tooLargeAnswer());
					}
					chunks.push(chunk);
				});
				incoming.on("error", fail);
				incoming.on("end", () => {
					const headers = new Headers();
					for (const [name, values] of Object.entries(
						incoming.headersDistinct,
					)) {
						for (const value of values ?? []) headers.append(name, value);
					}
					try {
						resolve(
							new Response(
								BODILESS.has(status)
									? null
									: new Uint8Array(
											decoded(
												Buffer.concat(chunks),
												incoming.headers["content-encoding"],
												maxBytes,
											),
										),
								{ status, statusText: incoming.statusMessage, headers },
							),
						);
					} catch (error) {
						fail(error);
					}
				});
			},
		);
		outgoing.on("error", fail);
		outgoing.end(body);
	});
};

setPinnedConnect(pinnedConnect);
