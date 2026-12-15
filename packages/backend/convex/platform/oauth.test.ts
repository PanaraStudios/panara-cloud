import { makeFunctionReference } from "convex/server";
import { ConvexError, convexToJson, jsonToConvex } from "convex/values";
import {
	exportJWK,
	exportPKCS8,
	generateKeyPair,
	type JWK,
	jwtVerify,
} from "jose";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from "../authLimits";
import { STEP_UP_REQUIRED } from "../lib/stepUp";
import {
	addMember,
	asApiKey,
	asFreshSession,
	asUser,
	SITE_URL,
	setup,
	type TestConvex,
} from "../test.setup";
import { hasSandboxAccess } from "./apiKeys";
import { API_KEY_AUDIENCE } from "./lib/apiGateway";
import { deleteApiKeysOf } from "./lib/apiKeyRows";
import { DEFAULT_OAUTH_TOOLS } from "./lib/apiSpec";
import { setHostResolverForTests } from "./lib/fetch";
import { networksOf, parseIp, pkceChallenge } from "./lib/oauth";

const PANEL = "https://panel.example.test";
const RESOURCE = `${PANEL}/api/mcp`;
const REDIRECT = "https://client.example.test/callback";
const DOCUMENT_URL = "https://client.example.test/oauth/client.json";
const VERIFIER = "a-verifier-that-is-long-enough-for-pkce-0123456789";
const PROXY_SECRET = "proxy-secret-for-tests";
const KEY_ID = "test-key";

let publicJwk: JWK;
let challenge: string;
const saved = { site: process.env.SITE_URL };

beforeAll(async () => {
	process.env.SITE_URL = PANEL;
	const { privateKey, publicKey } = await generateKeyPair("ES256", {
		extractable: true,
	});
	process.env.AGENT_JWT_PRIVATE_KEY = await exportPKCS8(privateKey);
	process.env.AGENT_JWT_KID = KEY_ID;
	publicJwk = await exportJWK(publicKey);
	challenge = await pkceChallenge(VERIFIER);
});

afterAll(() => {
	if (saved.site === undefined) delete process.env.SITE_URL;
	else process.env.SITE_URL = saved.site;
});

let documents: Record<string, () => Response>;

beforeEach(() => {
	documents = {};
	process.env.PANARA_CLOUD_PROXY_SECRET = PROXY_SECRET;
	setHostResolverForTests(async () => ["93.184.216.34"]);
});

afterEach(() => {
	setHostResolverForTests(null);
	vi.unstubAllGlobals();
	vi.useRealTimers();
	delete process.env.PANARA_CLOUD_PROXY_SECRET;
});

// Stands in for the deployment's function API (as in apiGateway.test.ts)
// and for the web, where client metadata documents live.
const serve = (t: TestConvex) => {
	vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
		if (input in documents) return documents[input]();
		if (input.startsWith("https://")) throw new Error(`No network: ${input}`);
		const headers = new Headers(init.headers);
		const token = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
		const { payload } = await jwtVerify(token, publicJwk, {
			issuer: `${SITE_URL}/api-key`,
			audience: API_KEY_AUDIENCE,
		});
		const body = JSON.parse(String(init.body));
		const identity = t.withIdentity({
			subject: payload.sub,
			issuer: payload.iss,
			organizationId: payload.organizationId as string,
			apiKeyId: payload.apiKeyId as string,
		});
		const kind = new URL(input).pathname.split("/").at(-1);
		const args = jsonToConvex(body.args[0]) as Record<string, unknown>;
		try {
			const value =
				kind === "query"
					? await identity.query(
							makeFunctionReference<"query">(body.path),
							args,
						)
					: kind === "mutation"
						? await identity.mutation(
								makeFunctionReference<"mutation">(body.path),
								args,
							)
						: await identity.action(
								makeFunctionReference<"action">(body.path),
								args,
							);
			return Response.json({
				status: "success",
				value: convexToJson(value === undefined ? null : value),
			});
		} catch (error) {
			return Response.json(
				error instanceof ConvexError
					? {
							status: "error",
							errorMessage: `Uncaught ConvexError: ${JSON.stringify(error.data)}`,
							errorData: convexToJson(error.data),
						}
					: { status: "error", errorMessage: `Uncaught ${String(error)}` },
				{ status: 560 },
			);
		}
	});
};

const form = (fields: Record<string, string | undefined>) => {
	const body = new URLSearchParams();
	for (const [name, value] of Object.entries(fields)) {
		if (value !== undefined) body.set(name, value);
	}
	return body.toString();
};

const tokenRequest = (
	t: TestConvex,
	fields: Record<string, string | undefined>,
	headers: Record<string, string> = {},
) =>
	t.fetch("/api/oauth/token", {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			...headers,
		},
		body: form(fields),
	});

const from = (ip: string) => ({
	[PROXY_SECRET_HEADER]: PROXY_SECRET,
	[CLIENT_IP_HEADER]: ip,
});

const register = async (
	t: TestConvex,
	metadata: Record<string, unknown> = {},
	headers: Record<string, string> = from("203.0.113.7"),
) =>
	await t.fetch("/api/oauth/register", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({
			client_name: "Test client",
			redirect_uris: [REDIRECT],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			...metadata,
		}),
	});

const registeredClient = async (t: TestConvex) =>
	((await (await register(t)).json()) as { client_id: string }).client_id;

const params = (clientId: string, overrides: Record<string, string> = {}) => ({
	client_id: clientId,
	redirect_uri: REDIRECT,
	response_type: "code",
	code_challenge: challenge,
	code_challenge_method: "S256",
	resource: RESOURCE,
	scope: "mcp:read mcp:write mcp:sandbox",
	state: "state-123",
	...overrides,
});

type Tokens = {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	scope: string;
	token_type: string;
};

// The whole flow as a client and its user go through it: register, the
// consent page (prepare, approve), then the code for tokens.
const connect = async (
	t: TestConvex,
	{
		userId = "alice",
		organizationId = "org-a",
		scopes = ["mcp:read", "mcp:write"],
		clientId,
	}: {
		userId?: string;
		organizationId?: string;
		scopes?: string[];
		clientId?: string;
	} = {},
) => {
	const client = clientId ?? (await registeredClient(t));
	const session = await asFreshSession(t, userId);
	const consent = await session.action(api.platform.oauth.prepare, {
		params: params(client),
	});
	if (consent.kind !== "consent") throw new Error(JSON.stringify(consent));
	const { url } = await session.action(api.platform.oauth.approve, {
		requestId: consent.requestId,
		organizationId,
		scopes,
	});
	const code = new URL(url).searchParams.get("code") ?? "";
	const response = await tokenRequest(t, {
		grant_type: "authorization_code",
		code,
		redirect_uri: REDIRECT,
		client_id: client,
		code_verifier: VERIFIER,
		resource: RESOURCE,
	});
	expect(response.status).toBe(200);
	return { clientId: client, code, tokens: (await response.json()) as Tokens };
};

const mcp = (t: TestConvex, token: string, body: unknown, query = "") =>
	t.fetch(`/api/mcp${query}`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			accept: "application/json, text/event-stream",
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});

const callTool = async (
	t: TestConvex,
	token: string,
	name: string,
	args: Record<string, unknown> = {},
) => {
	const response = await mcp(t, token, {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
	return {
		status: response.status,
		headers: response.headers,
		body: (await response.json()) as {
			result?: { content: { text: string }[]; isError?: boolean };
			error?: { message: string };
		},
	};
};

const listTools = async (t: TestConvex, token: string, query = "") => {
	const response = await mcp(
		t,
		token,
		{ jsonrpc: "2.0", id: 1, method: "tools/list" },
		query,
	);
	const body = (await response.json()) as {
		result: {
			tools: { name: string; annotations: { readOnlyHint: boolean } }[];
		};
	};
	return body.result.tools;
};

const rows = (t: TestConvex) =>
	t.run(async (ctx) => ({
		keys: await ctx.db.query("apiKeys").collect(),
		grants: await ctx.db.query("oauthGrants").collect(),
		tokens: await ctx.db.query("oauthTokens").collect(),
		codes: await ctx.db.query("oauthCodes").collect(),
		sandbox: await ctx.db.query("apiKeySandboxAccess").collect(),
		clients: await ctx.db.query("oauthClients").collect(),
		requests: await ctx.db.query("oauthAuthRequests").collect(),
	}));

const seed = async () => {
	const t = setup();
	await addMember(t, "org-a", "alice", "owner");
	await addMember(t, "org-b", "alice", "owner");
	serve(t);
	return t;
};

describe("discovery", () => {
	test("the panel publishes where to get a token and how", async () => {
		const t = setup();
		for (const path of [
			"/.well-known/oauth-protected-resource/api/mcp",
			"/.well-known/oauth-protected-resource",
		]) {
			const response = await t.fetch(path);
			expect(response.status).toBe(200);
			expect(response.headers.get("access-control-allow-origin")).toBe("*");
			expect(await response.json()).toMatchObject({
				resource: RESOURCE,
				authorization_servers: [PANEL],
				scopes_supported: ["mcp:read", "mcp:write", "mcp:sandbox"],
				bearer_methods_supported: ["header"],
			});
		}
		const server = await (
			await t.fetch("/.well-known/oauth-authorization-server")
		).json();
		expect(server).toMatchObject({
			issuer: PANEL,
			authorization_endpoint: `${PANEL}/oauth/authorize`,
			token_endpoint: `${PANEL}/api/oauth/token`,
			registration_endpoint: `${PANEL}/api/oauth/register`,
			revocation_endpoint: `${PANEL}/api/oauth/revoke`,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			client_id_metadata_document_supported: true,
			authorization_response_iss_parameter_supported: true,
		});
		expect(server.scopes_supported).not.toContain("offline_access");
		const preflight = await t.fetch("/api/oauth/token", { method: "OPTIONS" });
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
	});

	test("the MCP endpoint points a client without a token at the metadata, and still refuses browsers", async () => {
		const t = setup();
		const response = await t.fetch("/api/mcp", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toBe(
			`Bearer resource_metadata="${PANEL}/.well-known/oauth-protected-resource/api/mcp", scope="mcp:read mcp:write"`,
		);
		const browser = await t.fetch("/api/mcp", {
			method: "POST",
			headers: {
				origin: PANEL,
				authorization: "Bearer pco.at.anything",
				"content-type": "application/json",
			},
			body: "{}",
		});
		expect(browser.status).toBe(403);
	});
});

describe("client registration", () => {
	test("a public client gets an id and no secret; a confidential one a secret shown once", async () => {
		const t = setup();
		const response = await register(t);
		expect(response.status).toBe(201);
		const body = await response.json();
		expect(body.client_id).toMatch(/^pco\.client\./);
		expect(body.client_secret).toBeUndefined();
		expect(body.token_endpoint_auth_method).toBe("none");

		const confidential = await (
			await register(t, { token_endpoint_auth_method: undefined })
		).json();
		expect(confidential.token_endpoint_auth_method).toBe("client_secret_basic");
		expect(confidential.client_secret).toMatch(/^pco\.cs\./);
		const stored = await t.run((ctx) => ctx.db.query("oauthClients").collect());
		expect(JSON.stringify(stored)).not.toContain(confidential.client_secret);
	});

	test("refuses redirect addresses an attacker could use, and bad metadata", async () => {
		const t = setup();
		for (const uri of [
			"http://client.example.test/callback",
			"https://client.example.test/callback#frag",
			"javascript:alert(1)",
			"https://user:pass@client.example.test/cb",
			"not a url",
		]) {
			const response = await register(t, { redirect_uris: [uri] });
			expect(response.status, uri).toBe(400);
			expect((await response.json()).error).toBe("invalid_redirect_uri");
		}
		for (const uri of [
			"http://127.0.0.1:33418/callback",
			"http://localhost/cb",
			"com.example.app:/oauth",
		]) {
			expect((await register(t, { redirect_uris: [uri] })).status, uri).toBe(
				201,
			);
		}
		expect(
			(await register(t, { grant_types: ["client_credentials"] })).status,
		).toBe(400);
		expect(
			(await register(t, { token_endpoint_auth_method: "private_key_jwt" }))
				.status,
		).toBe(400);
		expect(
			(
				await t.fetch("/api/oauth/register", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						...from("203.0.113.7"),
					},
					body: "x".repeat(17 * 1024),
				})
			).status,
		).toBe(400);
	});

	test("counts by network, narrowest first", () => {
		expect(networksOf("198.51.100.7")).toEqual([
			"198.51.100.0/24",
			"198.51.0.0/16",
		]);
		expect(networksOf("::ffff:198.51.100.7")).toEqual(
			networksOf("198.51.100.7"),
		);
		expect(networksOf("::ffff:c633:6407")).toEqual(networksOf("198.51.100.7"));
		expect(networksOf("2001:db8:1:2::1")).toEqual([
			"2001:db8:1:2::/64",
			"2001:db8:1::/48",
			"2001:db8::/32",
		]);
		expect(networksOf("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff")).toEqual(
			networksOf("2001:db8:1:2::1"),
		);
		expect(networksOf("2001:db8::1")?.[0]).toBe("2001:db8:0:0::/64");
	});

	test("only an address as the proxy writes it is read", () => {
		for (const ip of [
			"1.2.3.4:5678",
			"[2001:db8::1]",
			"001.002.003.004",
			"1.2.3.256",
			"1.2.3",
			"fe80::1%eth0",
			"::ffff:1.2.3.4%eth0",
			"1:2:3:4:5:6:7:8:9",
			"1::2::3",
			"1:2:3:4:5:6:7::8",
			"1.2.3.4::",
			"unknown",
			"",
		]) {
			expect(parseIp(ip), ip).toBeNull();
		}
		expect(parseIp("::")).toEqual({ v6: [0, 0, 0, 0, 0, 0, 0, 0] });
		expect(parseIp("::1.2.3.4")).toEqual({
			v6: [0, 0, 0, 0, 0, 0, 0x102, 0x304],
		});
	});

	test("is limited per network: an IPv4 /24 or an IPv6 /64", async () => {
		const t = setup();
		const burst = async (ip: (i: number) => string) => {
			for (let i = 0; i < 30; i++) {
				expect((await register(t, {}, from(ip(i)))).status).toBe(201);
			}
		};
		await burst((i) => `198.51.100.${i + 1}`);
		const limited = await register(t, {}, from("198.51.100.250"));
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBeTruthy();
		expect((await register(t, {}, from("198.51.101.1"))).status).toBe(201);

		await burst((i) => `2001:db8:1:2::${(i + 1).toString(16)}`);
		expect(
			(await register(t, {}, from("2001:db8:1:2:ffff:ffff:ffff:ffff"))).status,
		).toBe(429);
		expect((await register(t, {}, from("2001:db8:1:3::1"))).status).toBe(201);
	});

	test("a wider network has a limit of its own, so a /48 is not 65,536 /64s", async () => {
		const t = setup();
		const statuses: number[] = [];
		for (let i = 0; i < 101; i++) {
			const ip = `2001:db8:7:${i.toString(16)}::1`;
			statuses.push((await register(t, {}, from(ip))).status);
		}
		expect(statuses.slice(0, 100).every((status) => status === 201)).toBe(true);
		expect(statuses.at(-1)).toBe(429);
		// The refusal spent nothing in the /64 it came from.
		expect((await register(t, {}, from("2001:db8:8::1"))).status).toBe(201);
	});

	test("an address that is not one is refused", async () => {
		const t = setup();
		for (const ip of ["1.2.3.4:5678", "[2001:db8::1]", "unknown"]) {
			expect((await register(t, {}, from(ip))).status).toBe(403);
		}
	});

	test("a registration without the panel proxy's proof is refused", async () => {
		const t = setup();
		for (const headers of [
			{},
			{ [CLIENT_IP_HEADER]: "198.51.100.1" },
			{ [PROXY_SECRET_HEADER]: "wrong", [CLIENT_IP_HEADER]: "198.51.100.1" },
		] as Record<string, string>[]) {
			const response = await register(t, {}, headers);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				error: "invalid_request",
				error_description: "Register through the panel's address",
			});
		}
		expect(
			await t.run((ctx) => ctx.db.query("oauthClients").collect()),
		).toEqual([]);
	});

	test("a registration nobody approves is deleted after an hour; a consent screen opened late keeps it a little longer", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const clients = () =>
			t.run((ctx) => ctx.db.query("oauthClients").collect());
		await registeredClient(t);
		vi.advanceTimersByTime(61 * 60 * 1000);
		await t.mutation(internal.platform.oauth.cleanup, {});
		expect(await clients()).toEqual([]);

		const clientId = await registeredClient(t);
		vi.advanceTimersByTime(55 * 60 * 1000);
		const session = await asFreshSession(t, "alice");
		const opened = await session.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		expect(opened.kind).toBe("consent");
		vi.advanceTimersByTime(10 * 60 * 1000);
		await t.mutation(internal.platform.oauth.cleanup, {});
		expect(await clients()).toHaveLength(1);
		vi.advanceTimersByTime(11 * 60 * 1000);
		await t.mutation(internal.platform.oauth.cleanup, {});
		expect(await clients()).toEqual([]);
	});

	test("past the panel-wide rate a registration replaces the oldest one nobody opened, and nobody is refused", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const clients = () =>
			t.run((ctx) => ctx.db.query("oauthClients").collect());
		const opened = await registeredClient(t);
		const session = await asFreshSession(t, "alice");
		expect(
			(
				await session.action(api.platform.oauth.prepare, {
					params: params(opened),
				})
			).kind,
		).toBe("consent");
		const ip = (i: number) => `198.${Math.floor(i / 25)}.${i % 25}.1`;
		const first = (await (await register(t, {}, from(ip(0)))).json()) as {
			client_id: string;
		};
		for (let i = 1; i < 999; i++) {
			expect((await register(t, {}, from(ip(i)))).status).toBe(201);
		}
		expect(await clients()).toHaveLength(1000);
		expect((await register(t, {}, from(ip(999)))).status).toBe(201);
		const ids = (await clients()).map((row) => row.clientId);
		expect(ids).toHaveLength(1000);
		expect(ids).toContain(opened);
		expect(ids).not.toContain(first.client_id);
	}, 120_000);
});

describe("the consent page", () => {
	test("problems before the redirect address is matched are shown, never sent to it", async () => {
		const t = await seed();
		const clientId = await registeredClient(t);
		const session = await asFreshSession(t, "alice");
		const prepare = (overrides: Record<string, string>) =>
			session.action(api.platform.oauth.prepare, {
				params: params(clientId, overrides),
			});
		for (const overrides of [
			{ client_id: "" },
			{ client_id: "pco.client.unknown" },
			{ redirect_uri: "https://evil.example.test/callback" },
		] as Record<string, string>[]) {
			const result = await prepare(overrides);
			expect(result.kind, JSON.stringify(overrides)).toBe("error");
			expect(result).not.toHaveProperty("returnTo");
		}

		const returnTo = async (overrides: Record<string, string>) => {
			const result = await prepare(overrides);
			if (result.kind !== "error" || !result.returnTo) {
				throw new Error(JSON.stringify(result));
			}
			expect(result.returnTo.host).toBe("client.example.test");
			const url = new URL(result.returnTo.url);
			expect(url.origin + url.pathname).toBe(REDIRECT);
			expect(url.searchParams.get("state")).toBe("state-123");
			expect(url.searchParams.get("iss")).toBe(PANEL);
			expect(url.searchParams.get("error_description")).toBe(result.message);
			return url.searchParams.get("error");
		};
		expect(await returnTo({ response_type: "token" })).toBe(
			"unsupported_response_type",
		);
		expect(await returnTo({ code_challenge_method: "plain" })).toBe(
			"invalid_request",
		);
		expect(await returnTo({ code_challenge: "" })).toBe("invalid_request");
		expect(await returnTo({ resource: "https://other.example.test/mcp" })).toBe(
			"invalid_target",
		);
		expect(await returnTo({ resource: "" })).toBe("invalid_target");
	});

	test("a client registered a moment ago never sends the browser anywhere by itself", async () => {
		const t = await seed();
		const target = "https://attacker.example.test/landing";
		const { client_id: clientId } = (await (
			await register(t, { redirect_uris: [target] })
		).json()) as { client_id: string };
		const session = await asFreshSession(t, "alice");
		for (const overrides of [
			{ response_type: "token" },
			{ code_challenge_method: "plain" },
			{ resource: "" },
			{ state: "x".repeat(2000) },
		] as Record<string, string>[]) {
			const result = await session.action(api.platform.oauth.prepare, {
				params: params(clientId, { redirect_uri: target, ...overrides }),
			});
			expect(result.kind).toBe("error");
			expect(result).not.toHaveProperty("url");
		}
	});

	test("the app's website is shown only on the host it returns to", async () => {
		const t = await seed();
		const session = await asFreshSession(t, "alice");
		const consentFor = async (clientUri: string) => {
			const { client_id: clientId } = (await (
				await register(t, { client_uri: clientUri })
			).json()) as { client_id: string };
			const consent = await session.action(api.platform.oauth.prepare, {
				params: params(clientId),
			});
			if (consent.kind !== "consent") throw new Error(JSON.stringify(consent));
			return consent.client;
		};
		expect(await consentFor("https://client.example.test/about")).toMatchObject(
			{ clientUri: "https://client.example.test/about" },
		);
		expect(await consentFor("https://bank.example.test/")).not.toHaveProperty(
			"clientUri",
		);
	});

	test("shows the client as it named itself, the scopes it asked for, and the organizations the user may connect", async () => {
		const t = await seed();
		await addMember(t, "org-c", "alice", "member");
		const clientId = await registeredClient(t);
		const consent = await (await asFreshSession(t, "alice")).action(
			api.platform.oauth.prepare,
			{ params: params(clientId) },
		);
		expect(consent).toMatchObject({
			kind: "consent",
			client: {
				clientId,
				name: "Test client",
				source: "registered",
				redirectHost: "client.example.test",
				loopbackOnly: false,
			},
			scopes: ["mcp:read", "mcp:write", "mcp:sandbox"],
		});
		// org-c: a member without "Access to API".
		expect(
			consent.kind === "consent" && consent.organizations.map((o) => o.id),
		).toEqual(["org-a", "org-b"]);
	});

	test("a client ID metadata document is fetched, checked and cached", async () => {
		const t = await seed();
		let fetched = 0;
		const document =
			(overrides: Record<string, unknown> = {}) =>
			() => {
				fetched++;
				return Response.json(
					{
						client_id: DOCUMENT_URL,
						client_name: "Document client",
						redirect_uris: [REDIRECT],
						token_endpoint_auth_method: "none",
						...overrides,
					},
					{ headers: { "cache-control": "max-age=600" } },
				);
			};
		documents[DOCUMENT_URL] = document();
		const session = await asFreshSession(t, "alice");
		const prepare = () =>
			session.action(api.platform.oauth.prepare, {
				params: params(DOCUMENT_URL),
			});
		expect(await prepare()).toMatchObject({
			kind: "consent",
			client: { name: "Document client", source: "document" },
		});
		await prepare();
		expect(fetched).toBe(1);

		const other = "https://client.example.test/oauth/other.json";
		documents[other] = document();
		const unusable = {
			kind: "error",
			message: "The app's metadata document could not be used",
		};
		const mismatch = await session.action(api.platform.oauth.prepare, {
			params: params(other),
		});
		expect(mismatch).toEqual(unusable);

		const secretive = "https://client.example.test/oauth/secret.json";
		documents[secretive] = document({
			client_id: secretive,
			token_endpoint_auth_method: "client_secret_basic",
		});
		expect(
			await session.action(api.platform.oauth.prepare, {
				params: params(secretive),
			}),
		).toEqual(unusable);

		const huge = "https://client.example.test/oauth/huge.json";
		documents[huge] = () =>
			new Response(`{"client_id":"${huge}","x":"${"x".repeat(70_000)}"}`);
		expect(
			await session.action(api.platform.oauth.prepare, {
				params: params(huge),
			}),
		).toEqual(unusable);

		const missing = "https://client.example.test/oauth/missing.json";
		documents[missing] = () => new Response("Not found", { status: 404 });
		expect(
			await session.action(api.platform.oauth.prepare, {
				params: params(missing),
			}),
		).toEqual(unusable);

		const { tokens } = await connect(t, { clientId: DOCUMENT_URL });
		expect(tokens.access_token).toMatch(/^pco\.at\./);
	});

	test("a metadata document is not fetched when where its host points cannot be checked, or is inside the network", async () => {
		const t = await seed();
		let fetched = 0;
		documents[DOCUMENT_URL] = () => {
			fetched++;
			return Response.json({
				client_id: DOCUMENT_URL,
				redirect_uris: [REDIRECT],
			});
		};
		const session = await asFreshSession(t, "alice");
		const prepare = () =>
			session.action(api.platform.oauth.prepare, {
				params: params(DOCUMENT_URL),
			});
		const unusable = {
			kind: "error",
			message: "The app's metadata document could not be used",
		};
		setHostResolverForTests(async () => null);
		expect(await prepare()).toEqual(unusable);
		setHostResolverForTests(async () => ["10.0.0.5"]);
		expect(await prepare()).toEqual(unusable);
		setHostResolverForTests(async () => []);
		expect(await prepare()).toEqual(unusable);
		expect(fetched).toBe(0);
		expect((await rows(t)).clients).toEqual([]);
	});

	test("nothing is fetched for a user who could not connect an app anyway", async () => {
		const t = await seed();
		await addMember(t, "org-c", "carol", "member");
		let fetched = 0;
		documents[DOCUMENT_URL] = () => {
			fetched++;
			return Response.json({
				client_id: DOCUMENT_URL,
				redirect_uris: [REDIRECT],
			});
		};
		const result = await (await asFreshSession(t, "carol")).action(
			api.platform.oauth.prepare,
			{ params: params(DOCUMENT_URL) },
		);
		expect(result).toEqual({
			kind: "error",
			message:
				"None of your organizations lets you use the API. Ask an admin for “Access to API”, then try again.",
		});
		expect(fetched).toBe(0);
		expect(await rows(t)).toMatchObject({ clients: [], requests: [] });
	});

	test("neither an API key nor a signed-out caller can open or approve a request", async () => {
		const t = await seed();
		const clientId = await registeredClient(t);
		await expect(
			asApiKey(t, "alice", "org-a").action(api.platform.oauth.prepare, {
				params: params(clientId),
			}),
		).rejects.toThrow(/Not available with an API key/);
		await expect(
			t.action(api.platform.oauth.prepare, { params: params(clientId) }),
		).rejects.toThrow(/Not authenticated/);
	});

	test("approving a connection needs a browser session and a step-up, whatever the setting", async () => {
		const t = await seed();
		const clientId = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		const approve = {
			requestId: consent.requestId,
			organizationId: "org-a",
			scopes: ["mcp:read"],
		};
		// The same user without a recent sign-in or confirmation.
		await expect(
			asUser(t, "alice").action(api.platform.oauth.approve, approve),
		).rejects.toThrow(STEP_UP_REQUIRED);
		await expect(
			asApiKey(t, "alice", "org-a").action(api.platform.oauth.approve, approve),
		).rejects.toThrow(/Not available with an API key/);
		await addMember(t, "org-a", "bob", "owner");
		await expect(
			(await asFreshSession(t, "bob")).action(
				api.platform.oauth.approve,
				approve,
			),
		).rejects.toThrow(/expired/);
		expect((await rows(t)).grants).toEqual([]);

		const { url } = await fresh.action(api.platform.oauth.approve, approve);
		const redirect = new URL(url);
		expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
		expect(redirect.searchParams.get("code")).toMatch(/^pco\.ac\./);
		expect(redirect.searchParams.get("state")).toBe("state-123");
		expect(redirect.searchParams.get("iss")).toBe(PANEL);
		// One approval per request.
		await expect(
			fresh.action(api.platform.oauth.approve, approve),
		).rejects.toThrow(/expired/);
		const audit = await t.run((ctx) =>
			ctx.db
				.query("auditEvents")
				.filter((q) => q.eq(q.field("action"), "oauth.grant"))
				.collect(),
		);
		expect(audit).toMatchObject([
			{
				organizationId: "org-a",
				actorType: "user",
				actorUserId: "alice",
				targetName: "Test client",
				details: { scopes: "mcp:read", redirectHost: "client.example.test" },
			},
		]);
	});

	test("a member without Access to API cannot connect an app in that organization", async () => {
		const t = await seed();
		await addMember(t, "org-c", "alice", "member");
		const clientId = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		await expect(
			fresh.action(api.platform.oauth.approve, {
				requestId: consent.requestId,
				organizationId: "org-c",
				scopes: ["mcp:read"],
			}),
		).rejects.toThrow();
		expect((await rows(t)).keys).toEqual([]);
	});

	test("deny sends the user back with access_denied and creates nothing", async () => {
		const t = await seed();
		const clientId = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		const { url } = await fresh.mutation(api.platform.oauth.deny, {
			requestId: consent.requestId,
		});
		expect(new URL(url).searchParams.get("error")).toBe("access_denied");
		expect(new URL(url).searchParams.get("state")).toBe("state-123");
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], codes: [] });
	});
});

describe("scopes the user grants", () => {
	test("sandbox is granted only when ticked, and write comes with it", async () => {
		const t = await seed();
		await connect(t, { scopes: ["mcp:read", "mcp:write"] });
		let state = await rows(t);
		expect(state.grants[0].scopes).toEqual(["mcp:read", "mcp:write"]);
		expect(state.sandbox).toEqual([]);

		const { tokens } = await connect(t, { scopes: ["mcp:sandbox"] });
		expect(tokens.scope).toBe("mcp:read mcp:write mcp:sandbox");
		state = await rows(t);
		const sandboxKey = state.grants.find((g) =>
			g.scopes.includes("mcp:sandbox"),
		)?.apiKeyId as Id<"apiKeys">;
		expect(await t.run((ctx) => hasSandboxAccess(ctx, sandboxKey))).toBe(true);
		expect(
			await t.run((ctx) => hasSandboxAccess(ctx, state.grants[0].apiKeyId)),
		).toBe(false);
	});

	test("a scope the client did not ask for cannot be granted", async () => {
		const t = await seed();
		const clientId = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId, { scope: "mcp:read" }),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		expect(consent.scopes).toEqual(["mcp:read"]);
		await expect(
			fresh.action(api.platform.oauth.approve, {
				requestId: consent.requestId,
				organizationId: "org-a",
				scopes: ["mcp:sandbox"],
			}),
		).rejects.toThrow(/at least one/);
	});
});

describe("the token endpoint", () => {
	test("a code works once, with its verifier, redirect and resource", async () => {
		const t = await seed();
		const { clientId, code, tokens } = await connect(t);
		expect(tokens).toMatchObject({
			token_type: "Bearer",
			expires_in: 3600,
			scope: "mcp:read mcp:write",
		});
		expect(tokens.access_token).toMatch(/^pco\.at\./);
		expect(tokens.refresh_token).toMatch(/^pco\.rt\./);
		const stored = JSON.stringify(await rows(t));
		expect(stored).not.toContain(tokens.access_token);
		expect(stored).not.toContain(tokens.refresh_token);
		expect(stored).not.toContain(code);

		// The code again: it leaked, so the connection ends.
		const again = await tokenRequest(t, {
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT,
			client_id: clientId,
			code_verifier: VERIFIER,
		});
		expect(again.status).toBe(400);
		expect((await again.json()).error).toBe("invalid_grant");
		expect((await rows(t)).grants).toEqual([]);
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(401);
	});

	test("a wrong verifier, redirect or resource spends the code", async () => {
		const t = await seed();
		for (const wrong of [
			{ code_verifier: `${VERIFIER}x` },
			{ redirect_uri: "https://client.example.test/other" },
			{ resource: "https://other.example.test/api/mcp" },
		]) {
			const clientId = await registeredClient(t);
			const fresh = await asFreshSession(t, "alice");
			const consent = await fresh.action(api.platform.oauth.prepare, {
				params: params(clientId),
			});
			if (consent.kind !== "consent") throw new Error("no consent");
			const { url } = await fresh.action(api.platform.oauth.approve, {
				requestId: consent.requestId,
				organizationId: "org-a",
				scopes: ["mcp:read"],
			});
			const request = {
				grant_type: "authorization_code",
				code: new URL(url).searchParams.get("code") ?? "",
				redirect_uri: REDIRECT,
				client_id: clientId,
				code_verifier: VERIFIER,
				resource: RESOURCE,
			};
			const refused = await tokenRequest(t, { ...request, ...wrong });
			expect(refused.status, JSON.stringify(wrong)).toBe(400);
			expect((await tokenRequest(t, request)).status).toBe(400);
		}
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
		const audit = await t.run((ctx) =>
			ctx.db
				.query("auditEvents")
				.filter((q) => q.eq(q.field("action"), "oauth.code_mismatch"))
				.collect(),
		);
		expect(
			audit.map((event) => ({
				organizationId: event.organizationId,
				outcome: event.outcome,
				actorType: event.actorType,
				targetName: event.targetName,
				reason: event.details?.reason,
			})),
		).toEqual(
			[
				"code_verifier does not match the code_challenge",
				"redirect_uri does not match the authorization request",
				"resource does not match the authorization request",
			].map((reason) => ({
				organizationId: "org-a",
				outcome: "denied",
				actorType: "system",
				targetName: "Test client",
				reason,
			})),
		);
	});

	test("another client cannot redeem the code, and PKCE is not optional", async () => {
		const t = await seed();
		const clientId = await registeredClient(t);
		const otherClient = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		const { url } = await fresh.action(api.platform.oauth.approve, {
			requestId: consent.requestId,
			organizationId: "org-a",
			scopes: ["mcp:read"],
		});
		const code = new URL(url).searchParams.get("code") ?? "";
		const stolen = await tokenRequest(t, {
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT,
			client_id: otherClient,
			code_verifier: VERIFIER,
		});
		expect((await stolen.json()).error).toBe("invalid_grant");
		const noVerifier = await tokenRequest(t, {
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT,
			client_id: clientId,
		});
		expect((await noVerifier.json()).error).toBe("invalid_request");
		expect(
			(
				await tokenRequest(t, {
					grant_type: "authorization_code",
					code,
					redirect_uri: REDIRECT,
					client_id: clientId,
					code_verifier: VERIFIER,
				})
			).status,
		).toBe(200);
	});

	test("a confidential client must authenticate", async () => {
		const t = await seed();
		const registered = await (
			await register(t, { token_endpoint_auth_method: "client_secret_basic" })
		).json();
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(registered.client_id),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		const { url } = await fresh.action(api.platform.oauth.approve, {
			requestId: consent.requestId,
			organizationId: "org-a",
			scopes: ["mcp:read"],
		});
		const fields = {
			grant_type: "authorization_code",
			code: new URL(url).searchParams.get("code") ?? "",
			redirect_uri: REDIRECT,
			code_verifier: VERIFIER,
		};
		const basic = (secret: string) => ({
			authorization: `Basic ${btoa(`${encodeURIComponent(registered.client_id)}:${encodeURIComponent(secret)}`)}`,
		});
		const wrong = await tokenRequest(t, fields, basic("pco.cs.wrong"));
		expect(wrong.status).toBe(401);
		expect(wrong.headers.get("www-authenticate")).toBe("Basic");
		const right = await tokenRequest(
			t,
			fields,
			basic(registered.client_secret),
		);
		expect(right.status).toBe(200);
	});

	test("refresh tokens rotate, and a replayed one ends the connection", async () => {
		const t = await seed();
		const { clientId, tokens } = await connect(t);
		const refresh = (token: string) =>
			tokenRequest(t, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: clientId,
				resource: RESOURCE,
			});
		const first = await refresh(tokens.refresh_token);
		expect(first.status).toBe(200);
		const next = (await first.json()) as Tokens;
		expect(next.refresh_token).not.toBe(tokens.refresh_token);
		expect((await callTool(t, next.access_token, "whoami")).status).toBe(200);
		// The earlier access token still works until it expires.
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(200);
		const third = await refresh(next.refresh_token);
		expect(third.status).toBe(200);

		// Its successor was used, so this is no retry of a lost answer.
		const replay = await refresh(tokens.refresh_token);
		expect((await replay.json()).error).toBe("invalid_grant");
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
		expect((await callTool(t, next.access_token, "whoami")).status).toBe(401);
		expect((await refresh(next.refresh_token)).status).toBe(400);
		const reuse = await t.run((ctx) =>
			ctx.db
				.query("auditEvents")
				.filter((q) => q.eq(q.field("action"), "oauth.reuse"))
				.collect(),
		);
		expect(reuse).toMatchObject([
			{
				organizationId: "org-a",
				outcome: "denied",
				details: { presented: "refresh_token" },
			},
		]);
	});

	test("a refresh retried soon after, before its answer was used, gets a new pair and leaves one refresh token live", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { clientId, tokens } = await connect(t);
		const refresh = (token: string) =>
			tokenRequest(t, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: clientId,
			});
		const liveRefreshTokens = async () =>
			(await rows(t)).tokens.filter(
				(row) => row.kind === "refresh" && row.rotatedAt === undefined,
			).length;
		const lost = (await (await refresh(tokens.refresh_token)).json()) as Tokens;
		vi.advanceTimersByTime(90 * 1000);
		const retried = await refresh(tokens.refresh_token);
		expect(retried.status).toBe(200);
		const answer = (await retried.json()) as Tokens;
		expect(answer.refresh_token).not.toBe(lost.refresh_token);
		expect(await liveRefreshTokens()).toBe(1);
		expect((await callTool(t, lost.access_token, "whoami")).status).toBe(401);
		expect((await callTool(t, answer.access_token, "whoami")).status).toBe(200);
		expect((await rows(t)).grants).toHaveLength(1);

		const later = await refresh(answer.refresh_token);
		expect(later.status).toBe(200);
		expect(await liveRefreshTokens()).toBe(1);
		// The newest successor has been used now: a replay.
		const replay = await refresh(tokens.refresh_token);
		expect((await replay.json()).error).toBe("invalid_grant");
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
	});

	test("a leaked refresh token used in the retry window cannot fork the connection", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { clientId, tokens } = await connect(t);
		const refresh = (token: string) =>
			tokenRequest(t, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: clientId,
			});
		const client = (await (
			await refresh(tokens.refresh_token)
		).json()) as Tokens;
		vi.advanceTimersByTime(60 * 1000);
		const attacker = await refresh(tokens.refresh_token);
		expect(attacker.status).toBe(200);
		vi.advanceTimersByTime(60 * 1000);
		const back = await refresh(client.refresh_token);
		expect((await back.json()).error).toBe("invalid_grant");
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
	});

	test("the retry is allowed once: the same token again ends the connection", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { clientId, tokens } = await connect(t);
		const refresh = (token: string) =>
			tokenRequest(t, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: clientId,
			});
		expect((await refresh(tokens.refresh_token)).status).toBe(200);
		expect((await refresh(tokens.refresh_token)).status).toBe(200);
		const again = await refresh(tokens.refresh_token);
		expect((await again.json()).error).toBe("invalid_grant");
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
	});

	test("a refresh token presented again after two minutes ends the connection, its successor unused or not", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { clientId, tokens } = await connect(t);
		const refresh = (token: string) =>
			tokenRequest(t, {
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: clientId,
			});
		expect((await refresh(tokens.refresh_token)).status).toBe(200);
		vi.advanceTimersByTime(3 * 60 * 1000);
		const replay = await refresh(tokens.refresh_token);
		expect((await replay.json()).error).toBe("invalid_grant");
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
	});

	test("access tokens expire after an hour", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { tokens } = await connect(t);
		vi.advanceTimersByTime(61 * 60 * 1000);
		const expired = await callTool(t, tokens.access_token, "whoami");
		expect(expired.status).toBe(401);
		expect(expired.headers.get("www-authenticate")).toContain(
			'error="invalid_token"',
		);
	});

	test("an expired token still gets the 401 that makes the client refresh after junk spent the failure budget", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { tokens } = await connect(t);
		vi.advanceTimersByTime(61 * 60 * 1000);
		// The cleanup has run since, as it does every 15 minutes.
		await t.mutation(internal.platform.oauth.cleanup, {});
		const list = (token: string) =>
			t.fetch("/api/mcp", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					accept: "application/json, text/event-stream",
					"content-type": "application/json",
					...from("198.51.100.66"),
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
		const statuses: number[] = [];
		for (let i = 0; i < 31; i++) {
			const junk = await list(`pco.at.junk${i}`);
			statuses.push(junk.status);
			if (junk.status === 401) {
				expect(junk.headers.get("www-authenticate")).toContain(
					'error="invalid_token"',
				);
			}
		}
		expect(statuses.at(0)).toBe(401);
		expect(statuses.at(-1)).toBe(429);
		const expired = await list(tokens.access_token);
		expect(expired.status).toBe(401);
		expect(expired.headers.get("www-authenticate")).toContain(
			'error="invalid_token"',
		);
	});

	test("revocation: a refresh token ends the connection, an access token only itself", async () => {
		const t = await seed();
		const { clientId, tokens } = await connect(t);
		const revoke = (token: string, client = clientId) =>
			t.fetch("/api/oauth/revoke", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: form({ token, client_id: client }),
			});
		expect(
			(await revoke(tokens.access_token, await registeredClient(t))).status,
		).toBe(200);
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(200);
		expect((await revoke(tokens.access_token)).status).toBe(200);
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(401);
		expect((await revoke(tokens.refresh_token)).status).toBe(200);
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
		expect((await revoke("pco.rt.unknown")).status).toBe(200);
	});

	test("unknown codes count against the invalid-key budget", async () => {
		const t = await seed();
		process.env.PANARA_CLOUD_PROXY_SECRET = PROXY_SECRET;
		const clientId = await registeredClient(t);
		let last: Response | undefined;
		for (let i = 0; i < 31; i++) {
			last = await tokenRequest(
				t,
				{
					grant_type: "authorization_code",
					code: `pco.ac.guess${i}`,
					redirect_uri: REDIRECT,
					client_id: clientId,
					code_verifier: VERIFIER,
				},
				{
					[PROXY_SECRET_HEADER]: PROXY_SECRET,
					[CLIENT_IP_HEADER]: "198.51.100.9",
				},
			);
		}
		expect(last?.status).toBe(429);
	});
});

describe("tool calls with an access token", () => {
	test("act as the user inside the approved organization, through the gateway, logged as the app", async () => {
		const t = await seed();
		const { tokens } = await connect(t);
		const who = await callTool(t, tokens.access_token, "whoami");
		expect(who.status).toBe(200);
		expect(JSON.parse(who.body.result?.content[0].text ?? "")).toMatchObject({
			userId: "alice",
			organizationId: "org-a",
			role: "owner",
			client: "Test client",
			scopes: ["mcp:read", "mcp:write"],
		});
		const created = await callTool(t, tokens.access_token, "projects_create", {
			organizationId: "org-a",
			name: "From an app",
		});
		expect(created.body.result?.isError).toBeUndefined();
		const audit = await t.run((ctx) =>
			ctx.db
				.query("auditEvents")
				.filter((q) => q.eq(q.field("action"), "project.create"))
				.collect(),
		);
		expect(audit).toMatchObject([
			{
				actorType: "apiKey",
				actorUserId: "alice",
				actorName: "OAuth: Test client",
			},
		]);
		const elsewhere = await callTool(t, tokens.access_token, "projects_list", {
			organizationId: "org-b",
		});
		expect(elsewhere.body.result?.isError).toBe(true);
		expect(elsewhere.body.result?.content[0].text).toMatch(/^403/);
		// Functions on the deny list are not tools at all.
		for (const name of ["platform_apiKeys_list", "platform_oauth_listMine"]) {
			const denied = await callTool(t, tokens.access_token, name, {
				organizationId: "org-a",
			});
			expect(
				denied.body.result?.content[0].text ?? denied.body.error?.message,
			).toMatch(/Unknown tool/);
		}
	});

	test("a read-only connection lists and runs queries only", async () => {
		const t = await seed();
		const { tokens } = await connect(t, { scopes: ["mcp:read"] });
		const tools = await listTools(t, tokens.access_token, "?groups=all");
		expect(tools.every((tool) => tool.annotations.readOnlyHint)).toBe(true);
		const write = await callTool(t, tokens.access_token, "projects_create", {
			organizationId: "org-a",
			name: "nope",
		});
		expect(write.body.result?.isError).toBe(true);
		expect(write.body.result?.content[0].text).toMatch(
			/^403: projects.create needs the mcp:write permission/,
		);
		const read = await callTool(t, tokens.access_token, "projects_list", {
			organizationId: "org-a",
		});
		expect(read.body.result?.isError).toBeUndefined();
	});

	test("an app lists the curated tools and search_tools; groups still narrow or widen", async () => {
		const t = await seed();
		const { tokens } = await connect(t);
		const tools = await listTools(t, tokens.access_token);
		expect(tools.slice(0, 2).map((tool) => tool.name)).toEqual([
			"whoami",
			"search_tools",
		]);
		expect(new Set(tools.slice(2).map((tool) => tool.name))).toEqual(
			new Set(DEFAULT_OAUTH_TOOLS.map((name) => name.replaceAll(".", "_"))),
		);
		expect(tools).toHaveLength(DEFAULT_OAUTH_TOOLS.length + 2);
		const all = await listTools(t, tokens.access_token, "?groups=all");
		expect(all.length).toBeGreaterThan(400);
		expect(all.map((tool) => tool.name)).not.toContain("search_tools");
		const narrow = await listTools(t, tokens.access_token, "?groups=projects");
		expect(
			narrow.every(
				(tool) => tool.name === "whoami" || tool.name.startsWith("projects_"),
			),
		).toBe(true);

		// A tool that is not listed can still be called.
		const found = await callTool(t, tokens.access_token, "search_tools", {
			query: "database backups",
		});
		const results = JSON.parse(found.body.result?.content[0].text ?? "[]") as {
			name: string;
		}[];
		expect(results.length).toBeGreaterThan(0);
		expect(
			results.some((tool) => tool.name.startsWith("databases_backups_")),
		).toBe(true);
		const tags = await callTool(t, tokens.access_token, "platform_tags_list", {
			organizationId: "org-a",
		});
		expect(tags.body.result?.isError).toBeUndefined();
	});

	test("an API key's tool list is unchanged, and ?groups=all is the same full list", async () => {
		const t = await seed();
		const { key } = await asUser(t, "alice").action(
			api.platform.apiKeys.create,
			{
				organizationId: "org-a",
				name: "ci",
			},
		);
		const tools = await listTools(t, key);
		expect(tools.map((tool) => tool.name)).not.toContain("search_tools");
		expect(tools.length).toBeGreaterThan(400);
		expect(
			(await listTools(t, key, "?groups=all")).map((tool) => tool.name),
		).toEqual(tools.map((tool) => tool.name));
	});

	test("OAuth tokens are refused by the REST API", async () => {
		const t = await seed();
		const { tokens } = await connect(t);
		for (const path of ["/api/v1/me", "/api/v1/projects"]) {
			const response = await t.fetch(path, {
				headers: { authorization: `Bearer ${tokens.access_token}` },
			});
			expect(response.status).toBe(401);
			expect((await response.json()).error).toMatch(/only by the MCP endpoint/);
		}
		const call = await t.fetch("/api/v1/call/projects.list", {
			method: "POST",
			headers: {
				authorization: `Bearer ${tokens.access_token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ organizationId: "org-a" }),
		});
		expect(call.status).toBe(401);
	});

	test("a token for a resource that is not this panel's MCP server is refused", async () => {
		const t = await seed();
		const { tokens } = await connect(t);
		await t.run(async (ctx) => {
			const [grantRow] = await ctx.db.query("oauthGrants").collect();
			await ctx.db.patch("oauthGrants", grantRow._id, {
				resource: "https://other.example.test/api/mcp",
			});
		});
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(401);
	});
});

describe("connections are listed and revoked as apps, not keys", () => {
	test("hidden from the key lists, refused by key revoke, listed and revoked as a connection", async () => {
		const t = await seed();
		const alice = asUser(t, "alice");
		await alice.action(api.platform.apiKeys.create, {
			organizationId: "org-a",
			name: "ci",
		});
		const { tokens } = await connect(t);
		expect(
			(
				await alice.query(api.platform.apiKeys.list, {
					organizationId: "org-a",
				})
			).map((key) => key.name),
		).toEqual(["ci"]);
		expect(
			(await alice.query(api.platform.apiKeys.listMine, {})).map(
				(key) => key.name,
			),
		).toEqual(["ci"]);
		const { grants } = await rows(t);
		await expect(
			alice.mutation(api.platform.apiKeys.revoke, {
				apiKeyId: grants[0].apiKeyId,
			}),
		).rejects.toThrow(/connected app/);

		const listed = await alice.query(api.platform.oauth.listMine, {});
		expect(listed).toMatchObject([
			{
				clientName: "Test client",
				organizationId: "org-a",
				scopes: ["mcp:read", "mcp:write"],
			},
		]);
		await expect(
			asApiKey(t, "alice", "org-a").query(api.platform.oauth.listMine, {}),
		).rejects.toThrow(/Not available with an API key/);
		await alice.mutation(api.platform.oauth.revoke, { grantId: listed[0]._id });
		expect(await rows(t)).toMatchObject({ grants: [], tokens: [], codes: [] });
		expect((await rows(t)).keys.map((key) => key.name)).toEqual(["ci"]);
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(401);
	});

	test("disconnecting an app asks for the step-up like revoking a key", async () => {
		const t = await seed();
		await connect(t);
		await t.run((ctx) =>
			ctx.db.insert("organizationSecurity", {
				organizationId: "org-a",
				requireStepUp: true,
			}),
		);
		const [listed] = await asUser(t, "alice").query(
			api.platform.oauth.listMine,
			{},
		);
		await expect(
			asUser(t, "alice").mutation(api.platform.oauth.revoke, {
				grantId: listed._id,
			}),
		).rejects.toThrow(STEP_UP_REQUIRED);
		await (await asFreshSession(t, "alice")).mutation(
			api.platform.oauth.revoke,
			{
				grantId: listed._id,
			},
		);
		expect((await rows(t)).grants).toEqual([]);
	});

	test("an admin may disconnect a member's app; another member may not", async () => {
		const t = await seed();
		await addMember(t, "org-a", "bob", "admin");
		await addMember(t, "org-a", "carol", "member");
		await connect(t);
		const [listed] = await asUser(t, "alice").query(
			api.platform.oauth.listMine,
			{},
		);
		await expect(
			asUser(t, "carol").mutation(api.platform.oauth.revoke, {
				grantId: listed._id,
			}),
		).rejects.toThrow(/admin role/);
		await asUser(t, "bob").mutation(api.platform.oauth.revoke, {
			grantId: listed._id,
		});
		expect((await rows(t)).grants).toEqual([]);
	});

	test("connections have their own limit; keys keep theirs", async () => {
		const t = await seed();
		await t.run(async (ctx) => {
			for (let i = 0; i < 20; i++) {
				const apiKeyId = await ctx.db.insert("apiKeys", {
					organizationId: "org-a",
					userId: "alice",
					name: `OAuth: app ${i}`,
					prefix: "OAuth",
					hash: `oauth-connection:${i}`,
				});
				await ctx.db.insert("oauthGrants", {
					apiKeyId,
					clientId: `pco.client.${i}`,
					clientName: `app ${i}`,
					userId: "alice",
					organizationId: "org-a",
					scopes: ["mcp:read"],
					resource: RESOURCE,
					connectedAt: Date.now(),
				});
			}
			for (let i = 0; i < 49; i++) {
				await ctx.db.insert("apiKeys", {
					organizationId: "org-a",
					userId: "alice",
					name: `key ${i}`,
					prefix: "pnr_x",
					hash: `hash-${i}`,
				});
			}
		});
		const alice = asUser(t, "alice");
		await alice.action(api.platform.apiKeys.create, {
			organizationId: "org-a",
			name: "the fiftieth",
		});
		await expect(
			alice.action(api.platform.apiKeys.create, {
				organizationId: "org-a",
				name: "one too many",
			}),
		).rejects.toThrow(/API key limit reached/);
		expect(
			(
				await alice.query(api.platform.apiKeys.list, {
					organizationId: "org-a",
				})
			).length,
		).toBe(50);
		const clientId = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		await expect(
			fresh.action(api.platform.oauth.approve, {
				requestId: consent.requestId,
				organizationId: "org-a",
				scopes: ["mcp:read"],
			}),
		).rejects.toThrow(/Connected app limit/);
	});
});

describe("connections end with the access they run on", () => {
	const assign = (t: TestConvex, userId: string, canAccessToAPI: boolean) =>
		asUser(t, "alice").mutation(api.permissions.assign, {
			organizationId: "org-a",
			userId,
			accessedProjects: [],
			accessedEnvironments: [],
			accessedServices: [],
			canCreateProjects: false,
			canDeleteProjects: false,
			canCreateServices: false,
			canDeleteServices: false,
			canCreateEnvironments: false,
			canDeleteEnvironments: false,
			canAccessToTraefikFiles: false,
			canAccessToDocker: false,
			canAccessToAPI,
			canAccessToSSHKeys: false,
			canAccessToGitProviders: false,
		});

	test("losing Access to API ends a member's connections, and getting it back does not revive them", async () => {
		const t = await seed();
		await addMember(t, "org-a", "dave", "member");
		await assign(t, "dave", true);
		const { tokens } = await connect(t, { userId: "dave" });
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(200);
		await assign(t, "dave", false);
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
		await assign(t, "dave", true);
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(401);
	});

	test("removing the member or lowering their role ends their connections", async () => {
		const t = await seed();
		await addMember(t, "org-a", "erin", "admin");
		await connect(t, { userId: "erin" });
		await t.mutation(internal.auth.onUpdate, {
			model: "member",
			oldDoc: {
				_id: "org-a:erin",
				organizationId: "org-a",
				userId: "erin",
				role: "admin",
				createdAt: 0,
			},
			newDoc: {
				_id: "org-a:erin",
				organizationId: "org-a",
				userId: "erin",
				role: "member",
				createdAt: 0,
			},
		} as never);
		expect((await rows(t)).grants).toEqual([]);

		await addMember(t, "org-b", "frank", "admin");
		const { tokens } = await connect(t, {
			userId: "frank",
			organizationId: "org-b",
		});
		await t.mutation(internal.auth.onDelete, {
			model: "member",
			doc: {
				_id: "org-b:frank",
				organizationId: "org-b",
				userId: "frank",
				role: "admin",
				createdAt: 0,
			},
		} as never);
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
		expect((await callTool(t, tokens.access_token, "whoami")).status).toBe(401);
	});

	test("a deactivated member's token stops working at once", async () => {
		const t = await seed();
		const { tokens } = await connect(t);
		await t.run(async (ctx) => {
			const membership = await ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", "org-a").eq("userId", "alice"),
				)
				.unique();
			if (membership) {
				await ctx.db.patch("memberships", membership._id, {
					deactivated: true,
				});
			}
		});
		const refused = await callTool(t, tokens.access_token, "whoami");
		expect(
			refused.body.result?.content[0].text ?? refused.body.error?.message,
		).toMatch(/deactivated/);
	});

	test("the cleanup of a user's keys reaches every page, connections included", async () => {
		const t = await seed();
		await t.run(async (ctx) => {
			for (let i = 0; i < 230; i++) {
				const apiKeyId = await ctx.db.insert("apiKeys", {
					organizationId: "org-a",
					userId: "alice",
					name: `row ${i}`,
					prefix: "pnr_x",
					hash: `hash-${i}`,
				});
				if (i % 3 === 0) {
					const grantId = await ctx.db.insert("oauthGrants", {
						apiKeyId,
						clientId: `pco.client.${i}`,
						clientName: "app",
						userId: "alice",
						organizationId: "org-a",
						scopes: ["mcp:read"],
						resource: RESOURCE,
					});
					await ctx.db.insert("oauthTokens", {
						hash: `token-${i}`,
						grantId,
						kind: "access",
						expiresAt: Date.now() + 60_000,
					});
				}
			}
			await deleteApiKeysOf(ctx, "alice", "org-a");
		});
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], tokens: [] });
	});

	test("a connection whose code is never redeemed is removed with the code", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const clientId = await registeredClient(t);
		const fresh = await asFreshSession(t, "alice");
		const consent = await fresh.action(api.platform.oauth.prepare, {
			params: params(clientId),
		});
		if (consent.kind !== "consent") throw new Error("no consent");
		await fresh.action(api.platform.oauth.approve, {
			requestId: consent.requestId,
			organizationId: "org-a",
			scopes: ["mcp:read"],
		});
		expect((await rows(t)).grants).toHaveLength(1);
		expect(
			await asUser(t, "alice").query(api.platform.oauth.listMine, {}),
		).toEqual([]);
		vi.advanceTimersByTime(3 * 60 * 1000);
		await t.mutation(internal.platform.oauth.cleanup, {});
		expect(await rows(t)).toMatchObject({ keys: [], grants: [], codes: [] });
		// Approved, so the registration stays.
		expect(
			await t.run((ctx) => ctx.db.query("oauthClients").collect()),
		).toHaveLength(1);
	});
});
