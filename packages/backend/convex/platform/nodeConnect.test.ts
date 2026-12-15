// @vitest-environment node

import { generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	brotliCompressSync,
	deflateRawSync,
	deflateSync,
	gzipSync,
} from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { encryptSecret } from "../lib/crypto";
import { addMember, asUser, setup } from "../test.setup";
import {
	providerFetch,
	providerFetchFollowing,
	setHostResolverForTests,
} from "./lib/fetch";
import { publicLookup } from "./lib/nodeConnect";

const answers = vi.hoisted(() => ({
	addresses: [] as { address: string; family: number }[],
	error: null as (Error & { code?: string }) | null,
}));

vi.mock("node:dns", async (original) => ({
	...(await original<typeof import("node:dns")>()),
	lookup: (
		_host: string,
		_options: unknown,
		callback: (error: Error | null, addresses: unknown) => void,
	) => callback(answers.error, answers.addresses),
}));

const createTransport = vi.hoisted(() =>
	vi.fn((_options: { host: string; servername?: string; port: number }) => ({
		sendMail: async () => ({}),
	})),
);

vi.mock("nodemailer", () => ({ default: { createTransport } }));

const noEvents = {
	appDeploy: false,
	appBuildError: false,
	databaseBackup: false,
	volumeBackup: false,
	dockerCleanup: false,
	serverThreshold: false,
	panelRestart: false,
	panelBackup: false,
};

let server: Server;
let port: number;
let requests: { method?: string; url?: string; token?: string; body: string }[];
let acceptEncodings: (string | undefined)[];
// Bytes of a large answer the server got to write before the connection
// ended.
let written: number;
const LARGE = 48 * 1024 * 1024;
const LARGE_CHUNK = Buffer.alloc(1024 * 1024, "a");
const PAYLOAD = JSON.stringify({ data: { data: { KEY: "välue" } } });
// What a server may answer with although nobody asked for compression.
const ENCODED: Record<string, { encoding: string; body: () => Buffer }> = {
	"/gzip": { encoding: "gzip", body: () => gzipSync(PAYLOAD) },
	"/deflate": { encoding: "deflate", body: () => deflateSync(PAYLOAD) },
	"/deflate-raw": { encoding: "deflate", body: () => deflateRawSync(PAYLOAD) },
	// Valid without a zlib header, and its first byte reads as one: a stored
	// block that is not the last, with a padding bit set.
	"/deflate-raw-stored": {
		encoding: "deflate",
		body: () => {
			const data = Buffer.from(PAYLOAD);
			const length = Buffer.alloc(4);
			length.writeUInt16LE(data.length, 0);
			length.writeUInt16LE(~data.length & 0xffff, 2);
			return Buffer.concat([
				Buffer.from([0x08]),
				length,
				data,
				Buffer.from([0x01, 0x00, 0x00, 0xff, 0xff]),
			]);
		},
	},
	"/br": { encoding: "br", body: () => brotliCompressSync(PAYLOAD) },
	"/twice": {
		encoding: "gzip, br",
		body: () => brotliCompressSync(gzipSync(PAYLOAD)),
	},
	"/bomb": {
		encoding: "gzip",
		body: () => gzipSync(Buffer.alloc(40 * 1024 * 1024)),
	},
	"/unknown": { encoding: "zstd", body: () => Buffer.from(PAYLOAD) },
	"/mislabelled": { encoding: "gzip", body: () => Buffer.from(PAYLOAD) },
	"/mislabelled-deflate": {
		encoding: "deflate",
		body: () => Buffer.from(PAYLOAD),
	},
};
const fetchMock = vi.fn(async () =>
	Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] }),
);

beforeEach(async () => {
	requests = [];
	acceptEncodings = [];
	written = 0;
	server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			requests.push({
				method: request.method,
				url: request.url,
				token: String(request.headers["x-token"]),
				body,
			});
			acceptEncodings.push(request.headers["accept-encoding"]);
			const encoded = ENCODED[request.url ?? ""];
			if (request.url?.startsWith("/large")) {
				response.writeHead(200, {
					"content-type": "application/octet-stream",
					...(request.url === "/large-gzip" && { "content-encoding": "gzip" }),
				});
				const write = () => {
					while (written < LARGE && !response.destroyed) {
						written += LARGE_CHUNK.length;
						if (!response.write(LARGE_CHUNK)) {
							response.once("drain", write);
							return;
						}
					}
					response.end();
				};
				write();
			} else if (encoded) {
				response
					.writeHead(200, {
						"content-type": "application/json",
						"content-encoding": encoded.encoding,
					})
					.end(request.method === "HEAD" ? undefined : encoded.body());
			} else if (request.headers["x-amz-target"]) {
				response
					.writeHead(200, { "content-type": "application/x-amz-json-1.1" })
					.end('{"SecretList":[],"Parameters":[]}');
			} else if (request.url === "/moved") {
				response.writeHead(302, { location: "http://169.254.169.254/" }).end();
			} else if (request.url === "/empty") {
				response.writeHead(204).end();
			} else {
				response.writeHead(201, { "x-reply": "yes" }).end("created");
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
	// The runtime's own resolver and connection, as in a Node action.
	setHostResolverForTests(null);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockClear();
	answers.error = null;
});

afterEach(async () => {
	setHostResolverForTests(async () => ["93.184.216.34"]);
	delete process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS;
	vi.unstubAllGlobals();
	await new Promise((resolve) => server.close(resolve));
});

describe("the outbound guard in the Node runtime", () => {
	test("a name that answers the connection with a private address is refused before any request", async () => {
		// Public over DNS over HTTPS (the fetch stub), private to the resolver
		// the connection uses.
		answers.addresses = [{ address: "127.0.0.1", family: 4 }];
		await expect(
			providerFetch(`http://split.example.test:${port}/`),
		).rejects.toThrow(
			/^split\.example\.test is on a private or internal network.*add split\.example\.test to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS/,
		);
		answers.addresses = [
			{ address: "93.184.216.34", family: 4 },
			{ address: "::ffff:10.0.0.7", family: 6 },
		];
		await expect(
			providerFetch(`http://split.example.test:${port}/`),
		).rejects.toThrow(/private or internal network/);
		expect(requests).toHaveLength(0);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("a tenant's notification and vault tests connect from this runtime", async () => {
		const t = setup();
		await addMember(t, "org2", "eve", "owner");
		setHostResolverForTests(null);
		answers.addresses = [{ address: "127.0.0.1", family: 4 }];
		const url = `http://split.example.test:${port}`;
		await expect(
			asUser(t, "eve").action(api.platform.notifications.test, {
				organizationId: "org2",
				channel: { type: "custom", endpoint: `${url}/api/query` },
				credentials: {},
			}),
		).rejects.toThrow(
			/split\.example\.test is on a private or internal network/,
		);
		await expect(
			asUser(t, "eve").action(api.platform.vaultActions.testConnection, {
				organizationId: "org2",
				providerType: "hashicorp",
				config: { url, token: "hvs.token" },
			}),
		).rejects.toThrow(
			/split\.example\.test is on a private or internal network/,
		);
		expect(requests).toHaveLength(0);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("a tenant's email channel reaches only a public SMTP server, at the address that was checked", async () => {
		const t = setup();
		await addMember(t, "org2", "eve", "owner");
		const email = (smtpServer: string, smtpPort = 587) => ({
			organizationId: "org2",
			channel: {
				type: "email" as const,
				smtpServer,
				smtpPort,
				username: "",
				fromAddress: "eve@example.com",
				toAddresses: ["eve@example.com"],
			},
			credentials: { password: "pw" },
		});
		answers.addresses = [{ address: "93.184.216.34", family: 4 }];
		for (const host of [
			"127.0.0.1",
			"2130706433",
			"10.0.0.5",
			"169.254.169.254",
			"::1",
			"[fd00::5]",
			"convex",
			"localhost",
		]) {
			await expect(
				asUser(t, "eve").action(
					api.platform.notifications.test,
					email(host, 3210),
				),
				host,
			).rejects.toThrow(/private or internal network/);
			await expect(
				asUser(t, "eve").action(api.platform.notifications.create, {
					...email(host, 3210),
					name: "mail",
					events: noEvents,
				}),
				host,
			).rejects.toThrow(/private or internal network/);
		}
		await expect(
			asUser(t, "eve").action(
				api.platform.notifications.test,
				email("http://smtp.example.com/x"),
			),
		).rejects.toThrow(
			"SMTP server must be a host name or an IP address, without a scheme or a path",
		);
		// A public name whose address is private when the connection is made.
		answers.addresses = [{ address: "10.0.0.7", family: 4 }];
		await expect(
			asUser(t, "eve").action(
				api.platform.notifications.test,
				email("smtp.example.com"),
			),
		).rejects.toThrow(/smtp\.example\.com is on a private or internal network/);
		expect(createTransport).not.toHaveBeenCalled();

		answers.addresses = [{ address: "93.184.216.34", family: 4 }];
		await asUser(t, "eve").action(
			api.platform.notifications.test,
			email("smtp.example.com"),
		);
		expect(createTransport.mock.calls[0]?.[0]).toMatchObject({
			host: "93.184.216.34",
			servername: "smtp.example.com",
			port: 587,
		});
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = "postfix:25";
		await asUser(t, "eve").action(
			api.platform.notifications.test,
			email("postfix", 25),
		);
		expect(createTransport.mock.calls[1]?.[0]).toMatchObject({
			host: "postfix",
			port: 25,
		});
	});

	test("an AWS vault's endpoint override reaches only a public address", async () => {
		const t = setup();
		await addMember(t, "org2", "eve", "owner");
		const aws = (
			providerType: "aws" | "aws-parameter-store",
			endpoint: string,
		) =>
			asUser(t, "eve").action(api.platform.vaultActions.testConnection, {
				organizationId: "org2",
				providerType,
				config: {
					region: "us-east-1",
					accessKeyId: "AKIDUMMY",
					secretAccessKey: "dummy",
					endpoint,
				},
			});
		answers.addresses = [{ address: "127.0.0.1", family: 4 }];
		for (const providerType of ["aws", "aws-parameter-store"] as const) {
			for (const endpoint of [
				`http://127.0.0.1:${port}`,
				"http://169.254.169.254",
				"http://10.0.0.5:8080",
				"http://localstack:4566",
				// Public by its name, private when the SDK connects.
				`http://split.example.test:${port}`,
			]) {
				await expect(aws(providerType, endpoint), endpoint).rejects.toThrow(
					/private or internal network/,
				);
			}
		}
		expect(requests).toHaveLength(0);
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = `127.0.0.1:${port}`;
		await aws("aws", `http://127.0.0.1:${port}`);
		await aws("aws-parameter-store", `http://127.0.0.1:${port}`);
		expect(requests).toHaveLength(2);
	});

	test("GitHub Enterprise requests pass the guard, and a redirect is followed only on the same host", async () => {
		const t = setup();
		await addMember(t, "org2", "eve", "owner");
		const { privateKey } = generateKeyPairSync("rsa", {
			modulusLength: 2048,
			publicKeyEncoding: { type: "spki", format: "pem" },
			privateKeyEncoding: { type: "pkcs1", format: "pem" },
		});
		const gitProviderId = await t.mutation(
			internal.sources.github.createFromManifest,
			{
				organizationId: "org2",
				userId: "eve",
				name: "GHE",
				githubUrl: "https://ghe.example.test",
				appName: "https://ghe.example.test/apps/panel",
				appId: 1,
				clientId: "Iv1.abc",
				secrets: [
					{ field: "githubPrivateKey", value: await encryptSecret(privateKey) },
				],
			},
		);
		await t.mutation(internal.sources.github.setInstallation, {
			gitProviderId,
			organizationId: "org2",
			userId: "eve",
			installationId: "1",
		});
		const calls: { url: string; redirect?: string; method?: string }[] = [];
		const base = "https://ghe.example.test/api/v3";
		let answer = (_url: string): Response =>
			new Response(null, { status: 404 });
		vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, redirect: init?.redirect, method: init?.method });
			return answer(url);
		});
		// The fetch stub is the connection from here on.
		setHostResolverForTests(async () => ["93.184.216.34"]);
		const test = () =>
			asUser(t, "eve").action(api.sources.github.testConnection, {
				gitProviderId,
			});

		answers.addresses = [{ address: "10.0.0.7", family: 4 }];
		await expect(test()).rejects.toThrow(
			/ghe\.example\.test is on a private or internal network/,
		);
		expect(calls).toHaveLength(0);

		// A renamed repository's redirect stays on the host and is followed.
		answers.addresses = [{ address: "93.184.216.34", family: 4 }];
		answer = (url) =>
			url.endsWith("/access_tokens")
				? Response.json(
						{
							token: "t",
							expires_at: new Date(Date.now() + 3_600_000).toISOString(),
							permissions: {},
							repository_selection: "all",
						},
						{ status: 201 },
					)
				: url.endsWith("/moved")
					? Response.json({
							total_count: 1,
							repositories: [
								{
									id: 1,
									name: "shop",
									full_name: "acme/shop",
									html_url: "https://ghe.example.test/acme/shop",
									owner: { login: "acme" },
								},
							],
						})
					: new Response(null, {
							status: 301,
							headers: { location: "/api/v3/moved" },
						});
		expect(await test()).toBe("Found 1 repositories");
		expect(calls.map((call) => call.url)).toEqual([
			`${base}/app/installations/1/access_tokens`,
			`${base}/installation/repositories?per_page=100`,
			`${base}/moved`,
		]);
		expect(calls.every((call) => call.redirect === "manual")).toBe(true);

		calls.length = 0;
		answer = () =>
			new Response(null, {
				status: 302,
				headers: { location: "http://169.254.169.254/latest/meta-data" },
			});
		await expect(providerFetchFollowing(`${base}/user`)).rejects.toThrow(
			"ghe.example.test redirected the request to http://169.254.169.254. Panara Cloud follows a redirect only on the same host: use the address the server redirects to.",
		);
		answer = () =>
			new Response(null, { status: 302, headers: { location: "/elsewhere" } });
		const posted = await providerFetchFollowing(`${base}/issues`, {
			method: "POST",
			body: "{}",
		});
		expect(posted.status).toBe(302);
		expect(calls).toHaveLength(2);
	});

	test("the socket gets exactly the addresses that were checked", () => {
		const lookedUp = (all: boolean) => {
			let result: unknown[] = [];
			publicLookup("public.example.test", { all }, (...args) => {
				result = args;
			});
			return result;
		};
		answers.addresses = [{ address: "93.184.216.34", family: 4 }];
		expect(lookedUp(false)).toEqual([null, "93.184.216.34", 4]);
		expect(lookedUp(true)).toEqual([null, answers.addresses]);
		answers.addresses = [];
		answers.error = Object.assign(new Error("getaddrinfo ENOTFOUND"), {
			code: "ENOTFOUND",
		});
		expect(String(lookedUp(true)[0])).toMatch(
			/or its name does not resolve.*Check the name for a typo/,
		);
	});

	test("a host the administrator allowed is reached, and a redirect is not followed", async () => {
		const base = `http://127.0.0.1:${port}`;
		await expect(providerFetch(`${base}/hook`)).rejects.toThrow(
			/private or internal network/,
		);
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = `127.0.0.1:${port}`;
		const response = await providerFetch(`${base}/hook?a=1`, {
			method: "POST",
			headers: { "X-Token": "t", "Content-Type": "application/json" },
			body: '{"text":"héllo"}',
		});
		expect(response.status).toBe(201);
		expect(response.headers.get("x-reply")).toBe("yes");
		expect(await response.text()).toBe("created");
		expect(requests).toEqual([
			{
				method: "POST",
				url: "/hook?a=1",
				token: "t",
				body: '{"text":"héllo"}',
			},
		]);
		const empty = await providerFetch(`${base}/empty`);
		expect(empty.status).toBe(204);
		await expect(providerFetch(`${base}/moved`)).rejects.toThrow(
			`Could not connect to 127.0.0.1:${port}: unexpected redirect`,
		);
		expect(requests).toHaveLength(3);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	// fetch decodes a compressed answer itself; node:http hands over the
	// bytes as they came.
	test("a compressed answer is decoded, up to a size limit", async () => {
		const base = `http://127.0.0.1:${port}`;
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = `127.0.0.1:${port}`;
		const paths = [
			"/gzip",
			"/deflate",
			"/deflate-raw",
			"/deflate-raw-stored",
			"/br",
			"/twice",
		];
		for (const path of paths) {
			const response = await providerFetch(`${base}${path}`);
			expect(await response.json(), path).toEqual(JSON.parse(PAYLOAD));
		}
		// The transport did not ask for any of it.
		expect(acceptEncodings).toEqual(Array(paths.length).fill(undefined));
		const head = await providerFetch(`${base}/gzip`, { method: "HEAD" });
		expect(await head.text()).toBe("");
		// 40 MB of zeros in about 40 kB.
		await expect(providerFetch(`${base}/bomb`)).rejects.toThrow(
			`Could not connect to 127.0.0.1:${port}: the answer is larger than 32 MB once decompressed`,
		);
		// A coding this transport does not read, or a body that is not what
		// its header says, comes through as it was sent.
		for (const path of ["/unknown", "/mislabelled", "/mislabelled-deflate"]) {
			const response = await providerFetch(`${base}${path}`);
			expect(await response.text(), path).toBe(PAYLOAD);
		}
	});

	// The limit holds for the bytes as they arrive, compressed or not: the
	// request ends there instead of the whole answer being kept first.
	test("an answer past the size limit ends the request", async () => {
		const base = `http://127.0.0.1:${port}`;
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = `127.0.0.1:${port}`;
		for (const path of ["/large", "/large-gzip"]) {
			written = 0;
			// Not `rejects`: a failure would print the whole answer.
			const outcome = await providerFetch(`${base}${path}`).then(
				(response) => `answered ${response.status}`,
				(error: Error) => error.message,
			);
			expect(outcome, path).toBe(
				`Could not connect to 127.0.0.1:${port}: the answer is larger than 32 MB`,
			);
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(written, path).toBeLessThan(LARGE);
		}
	});

	test("a caller's smaller limit ends the request there, before the answer is held", async () => {
		const base = `http://127.0.0.1:${port}`;
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = `127.0.0.1:${port}`;
		written = 0;
		const outcome = await providerFetch(`${base}/large`, {}, undefined, {
			maxBytes: 64 * 1024,
		}).then(
			(response) => `answered ${response.status}`,
			(error: Error) => error.message,
		);
		expect(outcome).toBe(
			`Could not connect to 127.0.0.1:${port}: the answer is larger than 64 KB`,
		);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(written).toBeLessThan(LARGE / 4);
	});
});
