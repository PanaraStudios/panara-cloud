import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	DNS_SPECS,
	type DnsClient,
	FETCH_DNS_CLIENTS,
	NODE_DNS_TYPES,
} from "./lib/dnsClients";
import { setHostResolverForTests } from "./lib/fetch";

type Reply = { status?: number; json?: unknown; text?: string };
type Handler = (request: {
	method: string;
	url: string;
	path: string;
	body: string | undefined;
}) => Reply | undefined;

let log: string[] = [];
let headers: Record<string, string>[] = [];
let handler: Handler = () => undefined;
// Each test starts two hours after the last, past OVH's cached clock offset.
let clock = Date.UTC(2026, 0, 2, 3, 4, 5);

beforeEach(() => {
	log = [];
	headers = [];
	handler = () => undefined;
	clock += 2 * 60 * 60 * 1000;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(clock);
	setHostResolverForTests(async () => ["93.184.216.34"]);
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		const method = init.method ?? "GET";
		const body = init.body === undefined ? undefined : String(init.body);
		log.push(`${method} ${url}${body === undefined ? "" : ` ${body}`}`);
		headers.push(init.headers as Record<string, string>);
		const parsed = new URL(url);
		const reply = handler({
			method,
			url,
			path: `${parsed.pathname}${parsed.search}`,
			body,
		}) ?? { status: 404, text: "" };
		return new Response(reply.text ?? JSON.stringify(reply.json), {
			status: reply.status ?? 200,
		});
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const client = (type: keyof typeof FETCH_DNS_CLIENTS) =>
	FETCH_DNS_CLIENTS[type] as DnsClient;

const message = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(ConvexError);
		return (error as ConvexError<string>).data;
	}
	return "no error";
};

test("which providers have a fetch client, and what each stores as a secret", () => {
	expect(Object.keys(FETCH_DNS_CLIENTS)).toEqual([
		"cloudflare",
		"porkbun",
		"infomaniak",
		"ovh",
	]);
	expect([...NODE_DNS_TYPES]).toEqual(["route53"]);
	expect(DNS_SPECS).toMatchInlineSnapshot(`
		{
		  "cloudflare": {
		    "apiToken": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "infomaniak": {
		    "apiToken": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "ovh": {
		    "applicationKey": {
		      "required": true,
		    },
		    "applicationSecret": {
		      "required": true,
		      "secret": true,
		    },
		    "consumerKey": {
		      "required": true,
		      "secret": true,
		    },
		    "endpoint": {
		      "default": "ovh-eu",
		      "oneOf": [
		        "ovh-eu",
		        "ovh-ca",
		        "ovh-us",
		        "kimsufi-eu",
		        "kimsufi-ca",
		        "soyoustart-eu",
		        "soyoustart-ca",
		      ],
		    },
		    "zone": {},
		  },
		  "porkbun": {
		    "apiKey": {
		      "required": true,
		      "secret": true,
		    },
		    "secretApiKey": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "route53": {
		    "accessKeyId": {
		      "required": true,
		      "secret": true,
		    },
		    "secretAccessKey": {
		      "required": true,
		      "secret": true,
		    },
		  },
		}
	`);
});

describe("Cloudflare", () => {
	const cf = client("cloudflare");
	const config = { apiToken: " cf-token " };
	const ok = (result: unknown) => ({
		json: { success: true, errors: [], result },
	});

	test("zones and records are read page by page", async () => {
		const zones = Array.from({ length: 51 }, (_, i) => ({
			id: `z${i}`,
			name: `zone${i}.example`,
			status: "active",
		}));
		handler = ({ path }) => {
			if (path.startsWith("/client/v4/zones?")) {
				return ok(
					path.endsWith("page=1") ? zones.slice(0, 50) : zones.slice(50),
				);
			}
			return ok([
				{
					id: "r1",
					type: "MX",
					name: "example.com",
					content: "mx.example.com",
					priority: 10,
					ttl: 1,
				},
				{
					id: "r2",
					type: "A",
					name: "www.example.com",
					content: "192.0.2.1",
					priority: 5,
					ttl: 300,
					proxied: true,
				},
				{
					id: "r3",
					type: "MX",
					name: "example.com",
					content: "plain.example.com",
					ttl: 60,
				},
			]);
		};
		const listed = await cf.listZones(config);
		expect(listed).toHaveLength(51);
		expect(listed[50]).toEqual({ id: "z50", name: "zone50.example" });
		expect(await cf.listRecords(config, "z1")).toEqual([
			{
				id: "r1",
				type: "MX",
				name: "example.com",
				content: "10 mx.example.com",
				ttl: 1,
				proxied: undefined,
			},
			{
				id: "r2",
				type: "A",
				name: "www.example.com",
				content: "192.0.2.1",
				ttl: 300,
				proxied: true,
			},
			{
				id: "r3",
				type: "MX",
				name: "example.com",
				content: "plain.example.com",
				ttl: 60,
				proxied: undefined,
			},
		]);
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://api.cloudflare.com/client/v4/zones?per_page=50&page=1",
			  "GET https://api.cloudflare.com/client/v4/zones?per_page=50&page=2",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?per_page=50&page=1",
			]
		`);
		expect(headers[0]).toEqual({
			Authorization: "Bearer cf-token",
			"Content-Type": "application/json",
		});
	});

	test("a new record is created with the value in Cloudflare's shape", async () => {
		handler = ({ method }) => (method === "GET" ? ok([]) : ok({ id: "new" }));
		const upsert = (type: string, content: string, extra = {}) =>
			cf.upsertRecord(config, {
				zoneId: "z1",
				type: type as "A",
				name: "a b.example.com",
				content,
				...extra,
			});
		expect(await upsert("A", " 192.0.2.1 ", { proxied: true })).toEqual({
			id: "new",
		});
		await upsert("CNAME", "target.example.com", { proxied: false, ttl: 120 });
		await upsert("TXT", "v=spf1 -all", { proxied: true });
		await upsert("MX", "20   mx.example.com");
		await upsert("MX", "mx.example.com");
		await upsert("SRV", " 10 5  5060 sip.example.com ");
		await upsert("CAA", '0 issue "letsencrypt.org"');
		await upsert("CAA", "128 issuewild letsencrypt.org");
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=A&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"A","name":"a b.example.com","content":"192.0.2.1","proxied":true,"ttl":1}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=CNAME&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"CNAME","name":"a b.example.com","content":"target.example.com","proxied":false,"ttl":120}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=TXT&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"TXT","name":"a b.example.com","content":"v=spf1 -all","ttl":1}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=MX&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"MX","name":"a b.example.com","content":"mx.example.com","priority":20,"ttl":1}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=MX&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"MX","name":"a b.example.com","content":"mx.example.com","priority":10,"ttl":1}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=SRV&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"SRV","name":"a b.example.com","data":{"priority":10,"weight":5,"port":5060,"target":"sip.example.com"},"ttl":1}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=CAA&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"CAA","name":"a b.example.com","data":{"flags":0,"tag":"issue","value":"letsencrypt.org"},"ttl":1}",
			  "GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?type=CAA&name=a%20b.example.com",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"CAA","name":"a b.example.com","data":{"flags":128,"tag":"issuewild","value":"letsencrypt.org"},"ttl":1}",
			]
		`);
	});

	test("a record with the same value is updated in place", async () => {
		const existing = [
			{
				id: "mx1",
				type: "MX",
				name: "example.com",
				content: "mx.example.com",
				priority: 20,
			},
			{ id: "a1", type: "A", name: "example.com", content: "192.0.2.1" },
			{ id: "srv0", type: "SRV", name: "example.com" },
			{
				id: "srv1",
				type: "SRV",
				name: "example.com",
				data: {
					priority: 10,
					weight: 5,
					port: 5060,
					target: "sip.example.com",
					extra: 1,
				},
			},
		];
		handler = ({ method, path }) =>
			method === "GET"
				? ok(existing)
				: ok({ id: `put:${path.split("/").pop()}` });
		const upsert = (type: string, content: string) =>
			cf.upsertRecord(config, {
				zoneId: "z1",
				type: type as "A",
				name: "example.com",
				content,
			});
		expect(await upsert("MX", "20 mx.example.com")).toEqual({ id: "put:mx1" });
		expect(await upsert("A", "192.0.2.1")).toEqual({ id: "put:a1" });
		expect(await upsert("SRV", "10 5 5060 sip.example.com")).toEqual({
			id: "put:srv1",
		});
		expect(await upsert("MX", "10 mx.example.com")).toEqual({
			id: "put:dns_records",
		});
		expect(
			log.filter((line) => !line.startsWith("GET")),
		).toMatchInlineSnapshot(`
			[
			  "PUT https://api.cloudflare.com/client/v4/zones/z1/dns_records/mx1 {"type":"MX","name":"example.com","content":"mx.example.com","priority":20,"ttl":1}",
			  "PUT https://api.cloudflare.com/client/v4/zones/z1/dns_records/a1 {"type":"A","name":"example.com","content":"192.0.2.1","ttl":1}",
			  "PUT https://api.cloudflare.com/client/v4/zones/z1/dns_records/srv1 {"type":"SRV","name":"example.com","data":{"priority":10,"weight":5,"port":5060,"target":"sip.example.com"},"ttl":1}",
			  "POST https://api.cloudflare.com/client/v4/zones/z1/dns_records {"type":"MX","name":"example.com","content":"mx.example.com","priority":10,"ttl":1}",
			]
		`);
	});

	test("update, delete and the connection test", async () => {
		handler = () => ok({ id: "r9" });
		expect(
			await cf.updateRecord(config, "z1", "r1", {
				type: "AAAA",
				name: "v6.example.com",
				content: "2001:db8::1",
				proxied: false,
			}),
		).toEqual({ id: "r9" });
		expect(await cf.deleteRecord(config, "z1", "r1")).toBeUndefined();
		expect(await cf.testConnection(config)).toBeUndefined();
		expect(log).toMatchInlineSnapshot(`
			[
			  "PUT https://api.cloudflare.com/client/v4/zones/z1/dns_records/r1 {"type":"AAAA","name":"v6.example.com","content":"2001:db8::1","proxied":false,"ttl":1}",
			  "DELETE https://api.cloudflare.com/client/v4/zones/z1/dns_records/r1",
			  "GET https://api.cloudflare.com/client/v4/zones?per_page=1",
			]
		`);
	});

	test("values it cannot send, and failures", async () => {
		const upsert = (type: string, content: string) => () =>
			cf.upsertRecord(config, {
				zoneId: "z1",
				type: type as "A",
				name: "x.example.com",
				content,
			});
		expect(await message(upsert("SRV", "10 5 5060"))).toBe(
			'Cloudflare: an SRV value must be "priority weight port target", got "10 5 5060"',
		);
		expect(await message(upsert("CAA", "issue letsencrypt.org"))).toBe(
			'Cloudflare: a CAA value must be `flags tag "value"`, got "issue letsencrypt.org"',
		);
		expect(log).toEqual([]);
		handler = () => ({
			status: 403,
			json: {
				success: false,
				errors: [{ message: "Invalid token" }, { message: "Try again" }],
			},
		});
		expect(await message(() => cf.testConnection(config))).toBe(
			"Cloudflare: request to /zones?per_page=1 failed: Invalid token, Try again",
		);
		handler = () => ({ status: 200, json: { success: false, errors: [] } });
		expect(await message(() => cf.deleteRecord(config, "z1", "r1"))).toBe(
			"Cloudflare: request to /zones/z1/dns_records/r1 failed (status 200)",
		);
		handler = () => ({ status: 502, text: "<html>bad gateway</html>" });
		expect(await message(() => cf.listZones(config))).toBe(
			"Cloudflare: request to /zones?per_page=50&page=1 failed (status 502)",
		);
		handler = () => ({ status: 200, text: "" });
		expect(await message(() => cf.listZones(config))).toBe(
			"Cloudflare: request to /zones?per_page=50&page=1 failed (status 200)",
		);
	});
});

describe("Porkbun", () => {
	const pb = client("porkbun");
	const config = { apiKey: "pk1", secretApiKey: "sk1" };
	const ok = (body: Record<string, unknown> = {}) => ({
		json: { status: "SUCCESS", ...body },
	});

	test("zones and records", async () => {
		handler = ({ path }) =>
			path.includes("listAll")
				? ok({ domains: [{ domain: "example.com", status: "ACTIVE" }] })
				: ok({
						records: [
							{
								id: "1",
								name: "example.com",
								type: "MX",
								content: "mx.example.com",
								ttl: "600",
								prio: "10",
							},
							{
								id: "2",
								name: "_sip.example.com",
								type: "SRV",
								content: "5 5060 sip.example.com",
								ttl: "300",
								prio: 0,
							},
							{
								id: "3",
								name: "www.example.com",
								type: "A",
								content: "192.0.2.1",
								ttl: "600",
								prio: "0",
							},
							{
								id: "4",
								name: "example.com",
								type: "MX",
								content: "mx2.example.com",
								ttl: "600",
								prio: null,
							},
						],
					});
		expect(await pb.listZones(config)).toEqual([
			{ id: "example.com", name: "example.com" },
		]);
		expect(await pb.listRecords(config, "example.com")).toEqual([
			{
				id: "1",
				type: "MX",
				name: "example.com",
				content: "10 mx.example.com",
				ttl: 600,
			},
			{
				id: "2",
				type: "SRV",
				name: "_sip.example.com",
				content: "0 5 5060 sip.example.com",
				ttl: 300,
			},
			{
				id: "3",
				type: "A",
				name: "www.example.com",
				content: "192.0.2.1",
				ttl: 600,
			},
			{
				id: "4",
				type: "MX",
				name: "example.com",
				content: "mx2.example.com",
				ttl: 600,
			},
		]);
		expect(log).toMatchInlineSnapshot(`
			[
			  "POST https://api.porkbun.com/api/json/v3/domain/listAll {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieve/example.com {"apikey":"pk1","secretapikey":"sk1"}",
			]
		`);
		expect(headers[0]).toEqual({ "Content-Type": "application/json" });
	});

	test("upsert edits a record with the same value, or creates one", async () => {
		handler = ({ path }) => {
			if (path.includes("retrieveByNameType")) {
				return ok({
					records: [
						{
							id: "7",
							name: "example.com",
							type: "MX",
							content: "mx.example.com",
							ttl: "600",
							prio: "10",
						},
						{
							id: "8",
							name: "www.example.com",
							type: "A",
							content: "192.0.2.1",
							ttl: "600",
						},
					],
				});
			}
			return ok({ id: 106926659 });
		};
		const upsert = (
			type: string,
			name: string,
			content: string,
			ttl?: number,
		) =>
			pb.upsertRecord(config, {
				zoneId: "example.com",
				type: type as "A",
				name,
				content,
				ttl,
			});
		expect(await upsert("MX", "example.com", " 10 mx.example.com ")).toEqual({
			id: "7",
		});
		expect(await upsert("A", "www.example.com", "192.0.2.1", 300)).toEqual({
			id: "8",
		});
		expect(await upsert("A", "www.example.com", "192.0.2.2")).toEqual({
			id: "106926659",
		});
		expect(await upsert("MX", "mail.example.com", "mx.example.com")).toEqual({
			id: "106926659",
		});
		expect(await upsert("TXT", "other.org", "hello")).toEqual({
			id: "106926659",
		});
		expect(
			await upsert("SRV", "_sip.example.com.", "0 5 5060 sip.example.com"),
		).toEqual({ id: "106926659" });
		expect(log).toMatchInlineSnapshot(`
			[
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieveByNameType/example.com/MX/ {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/edit/example.com/7 {"apikey":"pk1","secretapikey":"sk1","name":"","type":"MX","content":"mx.example.com","prio":"10","ttl":600}",
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieveByNameType/example.com/A/www {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/edit/example.com/8 {"apikey":"pk1","secretapikey":"sk1","name":"www","type":"A","content":"192.0.2.1","ttl":300}",
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieveByNameType/example.com/A/www {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/create/example.com {"apikey":"pk1","secretapikey":"sk1","name":"www","type":"A","content":"192.0.2.2","ttl":600}",
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieveByNameType/example.com/MX/mail {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/create/example.com {"apikey":"pk1","secretapikey":"sk1","name":"mail","type":"MX","content":"mx.example.com","ttl":600}",
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieveByNameType/example.com/TXT/other.org {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/create/example.com {"apikey":"pk1","secretapikey":"sk1","name":"other.org","type":"TXT","content":"hello","ttl":600}",
			  "POST https://api.porkbun.com/api/json/v3/dns/retrieveByNameType/example.com/SRV/_sip.example.com. {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/dns/create/example.com {"apikey":"pk1","secretapikey":"sk1","name":"_sip.example.com.","type":"SRV","content":"5 5060 sip.example.com","prio":"0","ttl":600}",
			]
		`);
	});

	test("update, delete, ping and failures", async () => {
		handler = () => ok();
		expect(
			await pb.updateRecord(config, "example.com", "7", {
				type: "A",
				name: "example.com",
				content: "192.0.2.9",
			}),
		).toEqual({ id: "7" });
		expect(await pb.deleteRecord(config, "example.com", "7")).toBeUndefined();
		expect(await pb.testConnection(config)).toBeUndefined();
		expect(log).toMatchInlineSnapshot(`
			[
			  "POST https://api.porkbun.com/api/json/v3/dns/edit/example.com/7 {"apikey":"pk1","secretapikey":"sk1","name":"","type":"A","content":"192.0.2.9","ttl":600}",
			  "POST https://api.porkbun.com/api/json/v3/dns/delete/example.com/7 {"apikey":"pk1","secretapikey":"sk1"}",
			  "POST https://api.porkbun.com/api/json/v3/ping {"apikey":"pk1","secretapikey":"sk1"}",
			]
		`);
		handler = () => ({
			status: 400,
			json: { status: "ERROR", message: "Invalid API key." },
		});
		expect(await message(() => pb.testConnection(config))).toBe(
			"Porkbun: request to /ping failed: Invalid API key.",
		);
		handler = () => ({ status: 200, json: { status: "ERROR" } });
		expect(await message(() => pb.testConnection(config))).toBe(
			"Porkbun: request to /ping failed (status 200)",
		);
		handler = () => ({ status: 503, text: "down" });
		expect(await message(() => pb.listZones(config))).toBe(
			"Porkbun: request to /domain/listAll failed (status 503)",
		);
	});
});

describe("Infomaniak", () => {
	const ik = client("infomaniak");
	const config = { apiToken: " ik-token\n" };
	const ok = (data: unknown, extra: Record<string, unknown> = {}) => ({
		json: { result: "success", data, ...extra },
	});

	test("zones are the account's domain products; records get full names", async () => {
		handler = ({ path }) => {
			if (path.startsWith("/1/products")) {
				return path.includes("page=1&")
					? ok([{ customer_name: "example.com" }], { pages: 2 })
					: ok([{ customer_name: "example.org" }], { pages: 2 });
			}
			return ok([
				{ id: 11, type: "A", source: ".", target: "192.0.2.1", ttl: 300 },
				{ id: 12, type: "A", source: "@", target: "192.0.2.2", ttl: "600" },
				{ id: "13", type: "A", source: "", target: "192.0.2.3", ttl: 60 },
				{
					id: 14,
					type: "TXT",
					source: "www",
					target: '"v=spf1 \\"x\\" -all"',
					ttl: 300,
				},
				{ id: 15, type: "TXT", source: "raw", target: '"broken', ttl: 300 },
				{ id: 16, type: "TXT", source: "bad", target: '"a"b"', ttl: 300 },
			]);
		};
		expect(await ik.listZones(config)).toEqual([
			{ id: "example.com", name: "example.com" },
			{ id: "example.org", name: "example.org" },
		]);
		expect(await ik.listRecords(config, "example.com")).toEqual([
			{
				id: "11",
				type: "A",
				name: "example.com",
				content: "192.0.2.1",
				ttl: 300,
			},
			{
				id: "12",
				type: "A",
				name: "example.com",
				content: "192.0.2.2",
				ttl: 600,
			},
			{
				id: "13",
				type: "A",
				name: "example.com",
				content: "192.0.2.3",
				ttl: 60,
			},
			{
				id: "14",
				type: "TXT",
				name: "www.example.com",
				content: 'v=spf1 "x" -all',
				ttl: 300,
			},
			{
				id: "15",
				type: "TXT",
				name: "raw.example.com",
				content: '"broken',
				ttl: 300,
			},
			{
				id: "16",
				type: "TXT",
				name: "bad.example.com",
				content: '"a"b"',
				ttl: 300,
			},
		]);
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://api.infomaniak.com/1/products?service_name=domain&page=1&per_page=100",
			  "GET https://api.infomaniak.com/1/products?service_name=domain&page=2&per_page=100",
			  "GET https://api.infomaniak.com/2/zones/example.com/records?with=records_description",
			]
		`);
		expect(headers[0]).toEqual({
			Authorization: "Bearer ik-token",
			"Content-Type": "application/json",
		});
	});

	test("upsert re-checks the server's filter before it updates", async () => {
		const candidates = [
			{ id: 20, type: "AAAA", source: ".", target: "192.0.2.1", ttl: 300 },
			{ id: 21, type: "A", source: "www", target: "192.0.2.1", ttl: 300 },
			{ id: 22, type: "A", source: "@", target: "192.0.2.1", ttl: 300 },
			{ id: 23, type: "TXT", source: "www", target: '"hello world"', ttl: 300 },
		];
		let created: unknown = { id: 31 };
		handler = ({ method }) => (method === "GET" ? ok(candidates) : ok(created));
		const upsert = (
			type: string,
			name: string,
			content: string,
			ttl?: number,
		) =>
			ik.upsertRecord(config, {
				zoneId: "example.com",
				type: type as "A",
				name,
				content,
				ttl,
			});
		expect(await upsert("A", "example.com.", " 192.0.2.1 ")).toEqual({
			id: "22",
		});
		expect(await upsert("TXT", "www.example.com", "hello world", 120)).toEqual({
			id: "23",
		});
		expect(await upsert("TXT", "www.example.com", '"hello world"')).toEqual({
			id: "23",
		});
		expect(await upsert("A", "www.example.com", "192.0.2.7")).toEqual({
			id: "31",
		});
		created = 32;
		expect(
			await upsert("CNAME", "elsewhere.org", "target.example.com"),
		).toEqual({ id: "32" });
		created = "33";
		expect(await upsert("TXT", "new.example.com", 'say "hi"')).toEqual({
			id: "33",
		});
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://api.infomaniak.com/2/zones/example.com/records?filter%5Bsource%5D=.&filter%5Btypes%5D%5B%5D=A",
			  "PUT https://api.infomaniak.com/2/zones/example.com/records/22 {"type":"A","source":".","target":"192.0.2.1","ttl":300}",
			  "GET https://api.infomaniak.com/2/zones/example.com/records?filter%5Bsource%5D=www&filter%5Btypes%5D%5B%5D=TXT",
			  "PUT https://api.infomaniak.com/2/zones/example.com/records/23 {"type":"TXT","source":"www","target":"\\"hello world\\"","ttl":120}",
			  "GET https://api.infomaniak.com/2/zones/example.com/records?filter%5Bsource%5D=www&filter%5Btypes%5D%5B%5D=TXT",
			  "PUT https://api.infomaniak.com/2/zones/example.com/records/23 {"type":"TXT","source":"www","target":"\\"hello world\\"","ttl":300}",
			  "GET https://api.infomaniak.com/2/zones/example.com/records?filter%5Bsource%5D=www&filter%5Btypes%5D%5B%5D=A",
			  "POST https://api.infomaniak.com/2/zones/example.com/records {"type":"A","source":"www","target":"192.0.2.7","ttl":300}",
			  "GET https://api.infomaniak.com/2/zones/example.com/records?filter%5Bsource%5D=elsewhere.org&filter%5Btypes%5D%5B%5D=CNAME",
			  "POST https://api.infomaniak.com/2/zones/example.com/records {"type":"CNAME","source":"elsewhere.org","target":"target.example.com","ttl":300}",
			  "GET https://api.infomaniak.com/2/zones/example.com/records?filter%5Bsource%5D=new&filter%5Btypes%5D%5B%5D=TXT",
			  "POST https://api.infomaniak.com/2/zones/example.com/records {"type":"TXT","source":"new","target":"\\"say \\\\\\"hi\\\\\\"\\"","ttl":300}",
			]
		`);
	});

	test("update, delete, the connection test and failures", async () => {
		handler = () => ok(true);
		expect(
			await ik.updateRecord(config, "exa mple.com", "21", {
				type: "TXT",
				name: "exa mple.com",
				content: "x",
			}),
		).toEqual({ id: "21" });
		expect(await ik.deleteRecord(config, "example.com", "21")).toBeUndefined();
		expect(await ik.testConnection(config)).toBeUndefined();
		expect(log).toMatchInlineSnapshot(`
			[
			  "PUT https://api.infomaniak.com/2/zones/exa%20mple.com/records/21 {"type":"TXT","source":".","target":"\\"x\\"","ttl":300}",
			  "DELETE https://api.infomaniak.com/2/zones/example.com/records/21",
			  "GET https://api.infomaniak.com/1/products?service_name=domain&per_page=1",
			]
		`);
		handler = () => ({
			status: 401,
			json: {
				result: "error",
				error: { code: "not_authorized", description: "Unauthorized" },
			},
		});
		expect(await message(() => ik.testConnection(config))).toBe(
			"Infomaniak: request to /1/products?service_name=domain&per_page=1 failed: Unauthorized",
		);
		handler = () => ({
			status: 400,
			json: { result: "error", error: { code: "validation_failed" } },
		});
		expect(
			await message(() => ik.deleteRecord(config, "example.com", "5")),
		).toBe(
			"Infomaniak: request to /2/zones/example.com/records/5 failed: validation_failed",
		);
		handler = () => ({ status: 500, text: "oops" });
		expect(await message(() => ik.listZones(config))).toBe(
			"Infomaniak: request to /1/products?service_name=domain&page=1&per_page=100 failed (status 500)",
		);
	});
});

describe("OVH", () => {
	const ovh = client("ovh");
	const config = {
		endpoint: "ovh-ca",
		applicationKey: "app-key",
		applicationSecret: "app-secret",
		consumerKey: "consumer-key",
	};
	const records: Record<string, unknown> = {
		"1": {
			id: 1,
			zone: "example.com",
			fieldType: "A",
			subDomain: "",
			target: "192.0.2.1",
			ttl: null,
		},
		"2": {
			id: 2,
			zone: "example.com",
			fieldType: "A",
			subDomain: "www",
			target: "192.0.2.2",
			ttl: 60,
		},
		"3": {
			id: 3,
			zone: "example.com",
			fieldType: "TXT",
			subDomain: null,
			target: '"hi"',
			ttl: 0,
		},
	};
	const serverTime = () => ({
		text: String(Math.floor(Date.now() / 1000) + 30),
	});
	const base =
		(rest: Handler): Handler =>
		(request) => {
			if (request.path === "/1.0/auth/time") return serverTime();
			const record = /\/record\/(\d+)$/.exec(request.path);
			if (request.method === "GET" && record)
				return { json: records[record[1] as string] };
			return rest(request);
		};

	test("requests are signed with the API's clock, which is asked once", async () => {
		handler = base(() => ({ json: ["example.com", "example.org"] }));
		expect(await ovh.listZones(config)).toEqual([
			{ id: "example.com", name: "example.com" },
			{ id: "example.org", name: "example.org" },
		]);
		await ovh.testConnection(config);
		expect(log).toEqual([
			"GET https://ca.api.ovh.com/1.0/auth/time",
			"GET https://ca.api.ovh.com/1.0/domain/zone",
			"GET https://ca.api.ovh.com/1.0/domain/zone",
		]);
		expect(headers[0]).toBeUndefined();
		const timestamp = String(Math.floor(Date.now() / 1000) + 30);
		const digest = await crypto.subtle.digest(
			"SHA-1",
			new TextEncoder().encode(
				`app-secret+consumer-key+GET+https://ca.api.ovh.com/1.0/domain/zone++${timestamp}`,
			),
		);
		const hex = [...new Uint8Array(digest)]
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("");
		expect(headers[1]).toEqual({
			"Content-Type": "application/json",
			"X-Ovh-Application": "app-key",
			"X-Ovh-Consumer": "consumer-key",
			"X-Ovh-Timestamp": timestamp,
			"X-Ovh-Signature": `$1$${hex}`,
		});
		// The default endpoint is Europe's, with a clock of its own.
		const { endpoint: _, ...european } = config;
		await ovh.testConnection(european);
		expect(log.slice(3)).toEqual([
			"GET https://eu.api.ovh.com/1.0/auth/time",
			"GET https://eu.api.ovh.com/1.0/domain/zone",
		]);
		expect(
			await message(() => ovh.listZones({ ...config, endpoint: "ovh-mars" })),
		).toBe('OVH: unknown endpoint "ovh-mars"');
		handler = () => ({ status: 500, text: "nope" });
		expect(
			await message(() => ovh.listZones({ ...config, endpoint: "kimsufi-eu" })),
		).toBe("OVH: could not read the API server time (status 500)");
		handler = () => ({ text: "soon" });
		expect(
			await message(() => ovh.listZones({ ...config, endpoint: "kimsufi-eu" })),
		).toBe("OVH: could not read the API server time (status 200)");
	});

	test("records are read one by one; a provider restricted to a zone stays in it", async () => {
		handler = base(() => ({ json: [1, 2, 3] }));
		expect(await ovh.listRecords(config, "example.com")).toEqual([
			{ id: "1", type: "A", name: "example.com", content: "192.0.2.1", ttl: 0 },
			{
				id: "2",
				type: "A",
				name: "www.example.com",
				content: "192.0.2.2",
				ttl: 60,
			},
			{ id: "3", type: "TXT", name: "example.com", content: '"hi"', ttl: 0 },
		]);
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://ca.api.ovh.com/1.0/auth/time",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/1",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/3",
			]
		`);

		log = [];
		const restricted = { ...config, zone: "example.com" };
		expect(await ovh.listZones(restricted)).toEqual([
			{ id: "example.com", name: "example.com" },
		]);
		await ovh.testConnection(restricted);
		expect(log).toEqual([
			"GET https://ca.api.ovh.com/1.0/domain/zone/example.com",
		]);
		const refused =
			'OVH: this provider is restricted to the zone "example.com", not "example.org"';
		const record = {
			type: "A" as const,
			name: "example.org",
			content: "192.0.2.1",
		};
		expect(
			await message(() => ovh.listRecords(restricted, "example.org")),
		).toBe(refused);
		expect(
			await message(() =>
				ovh.upsertRecord(restricted, { zoneId: "example.org", ...record }),
			),
		).toBe(refused);
		expect(
			await message(() =>
				ovh.updateRecord(restricted, "example.org", "1", record),
			),
		).toBe(refused);
		expect(
			await message(() => ovh.deleteRecord(restricted, "example.org", "1")),
		).toBe(refused);
		expect(log).toHaveLength(1);
	});

	test("upsert updates the record with the same target, or creates one, then refreshes the zone", async () => {
		handler = base(({ method, path }) => {
			if (method === "GET")
				return { json: path.includes("subDomain=www") ? [1, 2] : [] };
			if (method === "POST" && path.endsWith("/record"))
				return { json: { id: 44 } };
			return { text: "" };
		});
		expect(
			await ovh.upsertRecord(config, {
				zoneId: "example.com",
				type: "A",
				name: "www.example.com.",
				content: "192.0.2.2",
				ttl: 120,
			}),
		).toEqual({ id: "2" });
		expect(
			await ovh.upsertRecord(config, {
				zoneId: "example.com",
				type: "TXT",
				name: "example.com",
				content: "a b",
			}),
		).toEqual({ id: "44" });
		expect(log.slice(1)).toMatchInlineSnapshot(`
			[
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record?fieldType=A&subDomain=www",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/1",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "PUT https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2 {"subDomain":"www","target":"192.0.2.2","ttl":120}",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/refresh",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record?fieldType=TXT&subDomain=",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/record {"fieldType":"TXT","subDomain":"","target":"a b"}",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/refresh",
			]
		`);
	});

	test("update keeps the record unless its type changes", async () => {
		handler = base(({ method, path }) =>
			method === "POST" && path.endsWith("/record")
				? { json: { id: 55 } }
				: { text: "" },
		);
		const update = (type: string) =>
			ovh.updateRecord(config, "example.com", "2", {
				type: type as "A",
				name: "api.example.com",
				content: "192.0.2.9",
				ttl: 300,
			});
		expect(await update("A")).toEqual({ id: "2" });
		expect(await update("CNAME")).toEqual({ id: "55" });
		expect(await ovh.deleteRecord(config, "example.com", "2")).toBeUndefined();
		expect(log.slice(1)).toMatchInlineSnapshot(`
			[
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "PUT https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2 {"subDomain":"api","target":"192.0.2.9","ttl":300}",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/refresh",
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "DELETE https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/record {"fieldType":"CNAME","subDomain":"api","target":"192.0.2.9","ttl":300}",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/refresh",
			  "DELETE https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/refresh",
			]
		`);
	});

	test("a failed refresh and a failed replacement say what state the zone is in", async () => {
		let failing = (_: { method: string; path: string }) => false;
		handler = base((request) =>
			failing(request)
				? { status: 500, json: { message: "Internal error" } }
				: { json: { id: 66 } },
		);
		const update = () =>
			ovh.updateRecord(config, "example.com", "2", {
				type: "CNAME",
				name: "www.example.com",
				content: "target.example.com",
			});

		failing = ({ path }) => path.endsWith("/refresh");
		expect(
			await message(() => ovh.deleteRecord(config, "example.com", "2")),
		).toMatchInlineSnapshot(
			`"OVH: the record change was applied, but refreshing zone "example.com" failed, so it is not served yet. The next successful change to this zone will publish it, or you can refresh the zone from the OVH manager. Cause: OVH: request to POST /domain/zone/example.com/refresh failed: Internal error"`,
		);

		// The replacement fails, the original is put back.
		let posts = 0;
		failing = ({ method, path }) =>
			method === "POST" && path.endsWith("/record") && ++posts === 1;
		log = [];
		expect(await message(update)).toBe(
			"OVH: request to POST /domain/zone/example.com/record failed: Internal error",
		);
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "DELETE https://ca.api.ovh.com/1.0/domain/zone/example.com/record/2",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/record {"fieldType":"CNAME","subDomain":"www","target":"target.example.com"}",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/record {"fieldType":"A","subDomain":"www","target":"192.0.2.2","ttl":60}",
			  "POST https://ca.api.ovh.com/1.0/domain/zone/example.com/refresh",
			]
		`);

		failing = ({ method, path }) =>
			method === "POST" && path.endsWith("/record");
		expect(await message(update)).toMatchInlineSnapshot(
			`"OVH: could not replace the record and could not restore the original one, which has been deleted. Recreate it manually: A www.example.com -> 192.0.2.2. Original failure: OVH: request to POST /domain/zone/example.com/record failed: Internal error"`,
		);

		posts = 0;
		failing = ({ method, path }) =>
			path.endsWith("/refresh") ||
			(method === "POST" && path.endsWith("/record") && ++posts === 1);
		expect(await message(update)).toMatchInlineSnapshot(
			`"OVH: the replacement failed and the original record was restored, but refreshing zone "example.com" failed, so the restore is not served yet. Do not recreate it: the next successful change to this zone will publish it. Original failure: OVH: request to POST /domain/zone/example.com/record failed: Internal error"`,
		);
	});

	test("failures name the request, and a missing right is explained", async () => {
		handler = base(() => ({
			status: 403,
			json: { message: "This call has not been granted" },
		}));
		expect(await message(() => ovh.listZones(config))).toBe(
			"OVH: the credentials are missing the `GET /domain/zone` right, which lists your zones. A `GET /domain/zone/*` rule does not cover it, so add the rule without the wildcard as well.",
		);
		expect(await message(() => ovh.testConnection(config))).toMatch(
			/missing the `GET \/domain\/zone` right/,
		);
		expect(await message(() => ovh.listRecords(config, "example.com"))).toBe(
			"OVH: request to GET /domain/zone/example.com/record failed: This call has not been granted",
		);
		handler = base(() => ({ status: 401, json: { message: "" } }));
		expect(await message(() => ovh.listZones(config))).toBe(
			"OVH: request to GET /domain/zone failed (status 401)",
		);
		handler = base(() => ({ status: 502, text: "bad gateway" }));
		expect(
			await message(() => ovh.deleteRecord(config, "exa mple.com", "9")),
		).toBe(
			"OVH: request to DELETE /domain/zone/exa%20mple.com/record/9 failed (status 502)",
		);
	});
});
