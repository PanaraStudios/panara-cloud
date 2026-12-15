import { describe, expect, test } from "vitest";
import catalogJson from "../../api/catalog.json";
import { type Catalog, mcpTools, toolName } from "./lib/apiSpec";
import {
	type ApiResult,
	handleMcp,
	MAX_MCP_BATCH,
	MAX_MCP_GROUPS,
	type McpBackend,
} from "./lib/mcp";

// Requests and the answers the MCP server gave in 0.1.6, when it ran in the
// web app's Node server on the MCP TypeScript SDK 1.32.2 (recorded against
// a stand-in gateway: /me answers u1/o1/owner, every call a 429).
const GOLDEN: {
	name: string;
	status: number;
	headers: Record<string, string>;
	body: string;
}[] = [
	{
		name: "no key",
		status: 401,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
			"www-authenticate": "Bearer",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Send an API key as a Bearer token or x-api-key"},"id":null}',
	},
	{
		name: "browser origin",
		status: 403,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"The MCP endpoint is for MCP clients, not browsers"},"id":null}',
	},
	{
		name: "GET",
		status: 405,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
			allow: "POST",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Method not allowed"},"id":null}',
	},
	{
		name: "DELETE",
		status: 405,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
			allow: "POST",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Method not allowed"},"id":null}',
	},
	{
		name: "parse error",
		status: 400,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error"},"id":null}',
	},
	{
		name: "initialize",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"panara-cloud","title":"Panara Cloud","version":"1"},"instructions":"Tools run Panara Cloud operations as the API key\'s user, inside the key\'s organization. Call whoami first for the organizationId most tools need. Tool names follow the API: projects_list is the function projects.list."},"jsonrpc":"2.0","id":1}',
	},
	{
		name: "initialize old version",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"panara-cloud","title":"Panara Cloud","version":"1"},"instructions":"Tools run Panara Cloud operations as the API key\'s user, inside the key\'s organization. Call whoami first for the organizationId most tools need. Tool names follow the API: projects_list is the function projects.list."},"jsonrpc":"2.0","id":1}',
	},
	{
		name: "initialize unknown version",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"panara-cloud","title":"Panara Cloud","version":"1"},"instructions":"Tools run Panara Cloud operations as the API key\'s user, inside the key\'s organization. Call whoami first for the organizationId most tools need. Tool names follow the API: projects_list is the function projects.list."},"jsonrpc":"2.0","id":1}',
	},
	{
		name: "bad accept",
		status: 406,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Not Acceptable: Client must accept both application/json and text/event-stream"},"id":null}',
	},
	{
		name: "bad content-type",
		status: 415,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Unsupported Media Type: Content-Type must be application/json"},"id":null}',
	},
	{
		name: "notification",
		status: 202,
		headers: {
			"cache-control": "no-store",
		},
		body: "",
	},
	{
		name: "ping",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{},"jsonrpc":"2.0","id":2}',
	},
	{
		name: "bad protocol header",
		status: 400,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Bad Request: Unsupported protocol version: 1999-01-01 (supported versions: 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07)"},"id":null}',
	},
	{
		name: "unknown method",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","id":3,"error":{"code":-32601,"message":"Method not found"}}',
	},
	{
		name: "tools/list groups",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: "tools=10 first=whoami,projects_all,projects_create bytes=3921",
	},
	{
		name: "tools/call whoami",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{"content":[{"type":"text","text":"{\\n  \\"userId\\": \\"u1\\",\\n  \\"organizationId\\": \\"o1\\",\\n  \\"role\\": \\"owner\\"\\n}"}]},"jsonrpc":"2.0","id":5}',
	},
	{
		name: "tools/call fn",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{"content":[{"type":"text","text":"429: Rate limit exceeded Retry after 7s."}],"isError":true},"jsonrpc":"2.0","id":6}',
	},
	{
		name: "tools/call unknown",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"result":{"content":[{"type":"text","text":"Unknown tool nope_nope"}],"isError":true},"jsonrpc":"2.0","id":7}',
	},
	{
		name: "tools/call bad params",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","id":8,"error":{"code":-32603,"message":"[\\n  {\\n    \\"expected\\": \\"string\\",\\n    \\"code\\": \\"invalid_type\\",\\n    \\"path\\": [\\n      \\"params\\",\\n      \\"name\\"\\n    ],\\n    \\"message\\": \\"Invalid input: expected string, received undefined\\"\\n  },\\n  {\\n    \\"expected\\": \\"record\\",\\n    \\"code\\": \\"invalid_type\\",\\n    \\"path\\": [\\n      \\"params\\",\\n      \\"arguments\\"\\n    ],\\n    \\"message\\": \\"Invalid input: expected record, received number\\"\\n  }\\n]"}}',
	},
	{
		name: "batch",
		status: 200,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '[{"result":{},"jsonrpc":"2.0","id":9},{"result":{"content":[{"type":"text","text":"{\\n  \\"userId\\": \\"u1\\",\\n  \\"organizationId\\": \\"o1\\",\\n  \\"role\\": \\"owner\\"\\n}"}]},"jsonrpc":"2.0","id":10}]',
	},
	{
		name: "batch with initialize",
		status: 400,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Invalid Request: Only one initialization request is allowed"},"id":null}',
	},
	{
		name: "invalid jsonrpc",
		status: 400,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error: Invalid JSON-RPC message"},"id":null}',
	},
	{
		name: "too large",
		status: 413,
		headers: {
			"content-type": "application/json",
			"cache-control": "no-store",
		},
		body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Request larger than 4 MB"},"id":null}',
	},
];

const A = "application/json, text/event-stream";
const J = { "content-type": "application/json" };
const init = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "t", version: "1" },
	},
};
const key = { ...J, accept: A, "x-api-key": "k" };
const versioned = { ...key, "mcp-protocol-version": "2025-06-18" };
const rpc = (body: unknown) => JSON.stringify(body);

const REQUESTS: Record<string, RequestInit & { query?: string }> = {
	"no key": { method: "POST", headers: { ...J, accept: A }, body: rpc(init) },
	"browser origin": {
		method: "POST",
		headers: { ...key, origin: "http://evil" },
		body: rpc(init),
	},
	GET: { method: "GET", headers: { "x-api-key": "k" } },
	DELETE: { method: "DELETE", headers: { "x-api-key": "k" } },
	"parse error": { method: "POST", headers: key, body: "{nope" },
	initialize: { method: "POST", headers: key, body: rpc(init) },
	"initialize old version": {
		method: "POST",
		headers: key,
		body: rpc({
			...init,
			params: { ...init.params, protocolVersion: "2024-11-05" },
		}),
	},
	"initialize unknown version": {
		method: "POST",
		headers: key,
		body: rpc({
			...init,
			params: { ...init.params, protocolVersion: "1999-01-01" },
		}),
	},
	"bad accept": {
		method: "POST",
		headers: { ...J, accept: "application/json", "x-api-key": "k" },
		body: rpc(init),
	},
	"bad content-type": {
		method: "POST",
		headers: { "content-type": "text/plain", accept: A, "x-api-key": "k" },
		body: rpc(init),
	},
	notification: {
		method: "POST",
		headers: versioned,
		body: rpc({ jsonrpc: "2.0", method: "notifications/initialized" }),
	},
	ping: {
		method: "POST",
		headers: versioned,
		body: rpc({ jsonrpc: "2.0", id: 2, method: "ping" }),
	},
	"bad protocol header": {
		method: "POST",
		headers: { ...key, "mcp-protocol-version": "1999-01-01" },
		body: rpc({ jsonrpc: "2.0", id: 2, method: "ping" }),
	},
	"unknown method": {
		method: "POST",
		headers: key,
		body: rpc({ jsonrpc: "2.0", id: 3, method: "resources/list" }),
	},
	"tools/list groups": {
		method: "POST",
		headers: key,
		body: rpc({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
		query: "?groups=projects,nosuch",
	},
	"tools/call whoami": {
		method: "POST",
		headers: key,
		body: rpc({
			jsonrpc: "2.0",
			id: 5,
			method: "tools/call",
			params: { name: "whoami", arguments: {} },
		}),
	},
	"tools/call fn": {
		method: "POST",
		headers: key,
		body: rpc({
			jsonrpc: "2.0",
			id: 6,
			method: "tools/call",
			params: { name: "projects_list", arguments: { organizationId: "x" } },
		}),
	},
	"tools/call unknown": {
		method: "POST",
		headers: key,
		body: rpc({
			jsonrpc: "2.0",
			id: 7,
			method: "tools/call",
			params: { name: "nope_nope" },
		}),
	},
	"tools/call bad params": {
		method: "POST",
		headers: key,
		body: rpc({
			jsonrpc: "2.0",
			id: 8,
			method: "tools/call",
			params: { arguments: 3 },
		}),
	},
	batch: {
		method: "POST",
		headers: key,
		body: rpc([
			{ jsonrpc: "2.0", id: 9, method: "ping" },
			{ jsonrpc: "2.0", method: "notifications/initialized" },
			{
				jsonrpc: "2.0",
				id: 10,
				method: "tools/call",
				params: { name: "whoami" },
			},
		]),
	},
	"batch with initialize": {
		method: "POST",
		headers: key,
		body: rpc([init, { jsonrpc: "2.0", id: 9, method: "ping" }]),
	},
	"invalid jsonrpc": { method: "POST", headers: key, body: rpc({ foo: 1 }) },
	"too large": {
		method: "POST",
		headers: key,
		body: "x".repeat(4 * 1024 * 1024 + 1),
	},
};

const catalog = catalogJson as Catalog;
const byTool = new Map(
	catalog.functions.map((fn) => [toolName(fn.name), fn.name]),
);
const calls: string[] = [];

const backend: McpBackend = {
	whoAmI: async (apiKey): Promise<ApiResult> => {
		calls.push(`me ${apiKey}`);
		return {
			status: 200,
			body: { userId: "u1", organizationId: "o1", role: "owner" } as never,
			retryAfter: null,
		};
	},
	call: async (apiKey, name, args) => {
		calls.push(`call ${apiKey} ${name} ${JSON.stringify(args)}`);
		return {
			status: 429,
			body: { error: "Rate limit exceeded" },
			retryAfter: "7",
		};
	},
	tools: (groups) => mcpTools(catalog, groups),
	functionForTool: (tool) => byTool.get(tool),
};

const HEADERS = [
	"content-type",
	"cache-control",
	"www-authenticate",
	"allow",
	"retry-after",
	"mcp-session-id",
];

describe("the MCP server answers as the SDK-based one did", () => {
	for (const golden of GOLDEN) {
		test(golden.name, async () => {
			const { query = "", ...init } = REQUESTS[golden.name];
			const response = await handleMcp(
				new Request(`http://panel.test/api/mcp${query}`, init),
				backend,
			);
			expect(response.status).toBe(golden.status);
			const headers = Object.fromEntries(
				HEADERS.map((name) => [name, response.headers.get(name)]).filter(
					([, value]) => value !== null,
				),
			);
			expect(headers).toEqual(golden.headers);
			let text = await response.text();
			if (golden.name === "tools/list groups") {
				const tools = JSON.parse(text).result.tools as { name: string }[];
				text = `tools=${tools.length} first=${tools
					.slice(0, 3)
					.map((t) => t.name)} bytes=${text.length}`;
			}
			expect(text).toBe(golden.body);
		});
	}
});

test("a tool call reaches the gateway once, with the tool's function", async () => {
	calls.length = 0;
	await handleMcp(
		new Request("http://panel.test/api/mcp", REQUESTS["tools/call fn"]),
		backend,
	);
	expect(calls).toEqual(['call k projects.list {"organizationId":"x"}']);
});

describe("what one MCP request may cost before its key is known", () => {
	const counting = (keyStatus = 200) => {
		const seen = { tools: 0, whoAmI: 0, call: 0 };
		const counted: McpBackend = {
			whoAmI: async () => {
				seen.whoAmI++;
				return keyStatus === 200
					? {
							status: 200,
							body: { userId: "u1" } as never,
							retryAfter: null,
						}
					: {
							status: keyStatus,
							body: { error: "Invalid API key" },
							retryAfter: null,
						};
			},
			call: async () => {
				seen.call++;
				return { status: 200, body: { data: [] }, retryAfter: null };
			},
			tools: (groups) => {
				seen.tools++;
				return mcpTools(catalog, groups);
			},
			functionForTool: (tool) => byTool.get(tool),
		};
		return { seen, counted };
	};
	const post = (backend: McpBackend, count: number, name: string, query = "") =>
		handleMcp(
			new Request(`http://panel.test/api/mcp${query}`, {
				method: "POST",
				headers: key,
				body: rpc(
					Array.from({ length: count }, (_, id) => ({
						jsonrpc: "2.0",
						id,
						method: "tools/call",
						params: { name, arguments: { organizationId: "x" } },
					})),
				),
			}),
			backend,
		);

	test("a batch over the limit is refused before anything runs", async () => {
		const { seen, counted } = counting();
		const response = await post(counted, MAX_MCP_BATCH + 1, "nope_nope");
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			jsonrpc: "2.0",
			error: {
				code: -32600,
				message:
					"Invalid Request: a batch holds at most 100 messages; send the rest in another request",
			},
			id: null,
		});
		expect(seen).toEqual({ tools: 0, whoAmI: 0, call: 0 });
	});

	test("a batch of tool calls builds the tool list once and checks the key once", async () => {
		const { seen, counted } = counting();
		const response = await post(counted, 50, "projects_list");
		expect(response.status).toBe(200);
		expect(await response.json()).toHaveLength(50);
		expect(seen).toEqual({ tools: 1, whoAmI: 1, call: 50 });

		const unknown = counting();
		await post(unknown.counted, MAX_MCP_BATCH, "nope_nope");
		expect(unknown.seen).toEqual({ tools: 1, whoAmI: 1, call: 0 });
	});

	test("a batch of tool calls with a made-up key costs one key lookup", async () => {
		const { seen, counted } = counting(401);
		const response = await post(counted, MAX_MCP_BATCH, "projects_list");
		expect(response.status).toBe(401);
		expect(seen).toEqual({ tools: 0, whoAmI: 1, call: 0 });
	});

	test("a single tool call is still checked by the gateway alone", async () => {
		const { seen, counted } = counting();
		await post(counted, 1, "projects_list");
		expect(seen).toEqual({ tools: 1, whoAmI: 0, call: 1 });
	});

	test("an over-long groups list is refused", async () => {
		const { seen, counted } = counting();
		const groups = (count: number) =>
			`?groups=${Array.from({ length: count }, (_, i) => `g${i}`).join(",")}`;
		const response = await post(
			counted,
			1,
			"projects_list",
			groups(MAX_MCP_GROUPS + 1),
		);
		expect(response.status).toBe(400);
		expect((await response.json()).error.message).toBe(
			"Bad Request: groups names at most 100 groups or modules",
		);
		expect(seen).toEqual({ tools: 0, whoAmI: 0, call: 0 });
		expect(
			(await post(counted, 1, "nope_nope", groups(MAX_MCP_GROUPS))).status,
		).toBe(200);
	});
});

describe("OAuth access tokens", () => {
	const CHALLENGE = 'Bearer resource_metadata="http://panel.test/meta"';
	const connection = (status = 200) => {
		const seen: { access: unknown[]; calls: string[] } = {
			access: [],
			calls: [],
		};
		const oauth: McpBackend = {
			...backend,
			whoAmI: async (credential) => {
				seen.calls.push(`me ${credential}`);
				return status === 200
					? {
							status: 200,
							body: { userId: "u1", scopes: ["mcp:read"] } as never,
							retryAfter: null,
						}
					: {
							status,
							body: { error: "Invalid or expired access token" },
							retryAfter: null,
						};
			},
			call: async (credential, name) => {
				seen.calls.push(`call ${credential} ${name}`);
				return status === 200
					? { status: 200, body: { data: [] }, retryAfter: null }
					: {
							status,
							body: { error: "Invalid or expired access token" },
							retryAfter: null,
						};
			},
			tools: (groups, access) => {
				seen.access.push(access);
				return mcpTools(catalog, groups);
			},
			challenge: (error) =>
				error ? `${CHALLENGE}, error="${error}"` : CHALLENGE,
		};
		return { seen, oauth };
	};
	const post = (
		target: McpBackend,
		body: unknown,
		credential?: string,
		query = "",
	) =>
		handleMcp(
			new Request(`http://panel.test/api/mcp${query}`, {
				method: "POST",
				headers: {
					...J,
					accept: A,
					...(credential ? { authorization: `Bearer ${credential}` } : {}),
				},
				body: rpc(body),
			}),
			target,
		);
	const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };

	test("a request without a credential is pointed at the resource metadata", async () => {
		const { oauth } = connection();
		const response = await post(oauth, list);
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toBe(CHALLENGE);
	});

	test("a rejected access token is an HTTP 401 with invalid_token, so the client refreshes", async () => {
		const { oauth } = connection(401);
		for (const body of [
			list,
			{
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "projects_list", arguments: {} },
			},
		]) {
			const response = await post(oauth, body, "pco.at.x");
			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toBe(
				`${CHALLENGE}, error="invalid_token"`,
			);
		}
	});

	test("the tool list learns the connection's scopes; an API key's does not", async () => {
		const { seen, oauth } = connection();
		await post(oauth, list, "pco.at.x");
		await post(oauth, list, "pnr_key");
		expect(seen.access).toEqual([{ scopes: ["mcp:read"] }, undefined]);
	});

	test("?groups=all lists the same tools as no groups for an API key", async () => {
		const names = async (query: string) =>
			(
				(await (await post(backend, list, "pnr_key", query)).json()) as {
					result: { tools: { name: string }[] };
				}
			).result.tools.map((tool) => tool.name);
		expect(await names("?groups=all")).toEqual(await names(""));
		expect((await names("?groups=projects")).length).toBeLessThan(
			(await names("")).length,
		);
	});
});
