import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setHostResolverForTests } from "./lib/fetch";
import {
	FETCH_VAULT_CLIENTS,
	findVaultReferences,
	isVaultProviderAssigned,
	parseScalewayRef,
	VAULT_SPECS,
	type VaultClient,
} from "./lib/vaultClients";

type Reply = { status?: number; json?: unknown; text?: string };
type Handler = (request: {
	method: string;
	url: URL;
	path: string;
}) => Reply | undefined;

let log: string[] = [];
let handler: Handler = () => undefined;

beforeEach(() => {
	log = [];
	handler = () => undefined;
	setHostResolverForTests(async () => ["93.184.216.34"]);
	vi.stubGlobal("fetch", async (target: string, init: RequestInit = {}) => {
		const method = init.method ?? "GET";
		log.push(
			[
				`${method} ${target}`,
				JSON.stringify(init.headers),
				...(init.body === undefined ? [] : [String(init.body)]),
			].join(" | "),
		);
		const url = new URL(target);
		const reply = handler({ method, url, path: url.pathname }) ?? {
			status: 404,
			text: "not found",
		};
		return new Response(reply.text ?? JSON.stringify(reply.json), {
			status: reply.status ?? 200,
		});
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const client = (type: keyof typeof FETCH_VAULT_CLIENTS) =>
	FETCH_VAULT_CLIENTS[type] as Required<VaultClient>;

const message = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(ConvexError);
		return (error as ConvexError<string>).data;
	}
	return "no error";
};

test("references, assignments and what each provider stores", () => {
	expect(
		findVaultReferences(
			"a=${{vault.main.app/prod:DB}} b=${{vault.other_1-x.KEY}} ${{vault.main.x}}${{vault..y}} ${{vault.bad name.z}} ${{vault.main.}}",
		),
	).toEqual([
		{ provider: "main", ref: "app/prod:DB" },
		{ provider: "other_1-x", ref: "KEY" },
		{ provider: "main", ref: "x" },
	]);
	expect(findVaultReferences("plain")).toEqual([]);

	const assignments = [
		{ projectId: "p1", environmentIds: [] },
		{ projectId: "p2", environmentIds: ["e1"] },
	];
	expect(isVaultProviderAssigned(assignments, "p1", "e9")).toBe(true);
	expect(isVaultProviderAssigned(assignments, "p2", "e1")).toBe(true);
	expect(isVaultProviderAssigned(assignments, "p2", "e2")).toBe(false);
	expect(isVaultProviderAssigned(assignments, "p2")).toBe(true);
	expect(isVaultProviderAssigned(assignments, "p3")).toBe(false);

	expect(Object.keys(FETCH_VAULT_CLIENTS)).toEqual([
		"hashicorp",
		"infisical",
		"doppler",
		"azure",
		"scaleway",
		"phase",
	]);
	expect(VAULT_SPECS).toMatchInlineSnapshot(`
		{
		  "aws": {
		    "accessKeyId": {
		      "required": true,
		    },
		    "endpoint": {
		      "url": true,
		    },
		    "region": {
		      "required": true,
		    },
		    "secretAccessKey": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "aws-parameter-store": {
		    "accessKeyId": {
		      "required": true,
		    },
		    "endpoint": {
		      "url": true,
		    },
		    "parameterPath": {
		      "pattern": {
		        "message": "Parameter discovery path must start with /",
		        "regex": /\\^\\\\//,
		      },
		    },
		    "region": {
		      "required": true,
		    },
		    "secretAccessKey": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "azure": {
		    "clientId": {
		      "required": true,
		    },
		    "clientSecret": {
		      "required": true,
		      "secret": true,
		    },
		    "tenantId": {
		      "required": true,
		    },
		    "vaultUri": {
		      "required": true,
		      "url": true,
		    },
		  },
		  "doppler": {
		    "config": {},
		    "project": {},
		    "serviceToken": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "hashicorp": {
		    "mount": {
		      "default": "secret",
		    },
		    "namespace": {},
		    "token": {
		      "required": true,
		      "secret": true,
		    },
		    "url": {
		      "required": true,
		      "url": true,
		    },
		  },
		  "infisical": {
		    "clientId": {
		      "required": true,
		    },
		    "clientSecret": {
		      "required": true,
		      "secret": true,
		    },
		    "environmentSlug": {
		      "required": true,
		    },
		    "projectId": {
		      "required": true,
		    },
		    "secretPath": {
		      "default": "/",
		    },
		    "siteUrl": {
		      "default": "https://app.infisical.com",
		      "url": true,
		    },
		  },
		  "phase": {
		    "apiUrl": {
		      "default": "https://api.phase.dev",
		      "url": true,
		    },
		    "appId": {
		      "required": true,
		    },
		    "env": {
		      "required": true,
		    },
		    "path": {
		      "default": "/",
		    },
		    "token": {
		      "required": true,
		      "secret": true,
		    },
		  },
		  "scaleway": {
		    "apiUrl": {
		      "default": "https://api.scaleway.com",
		      "url": true,
		    },
		    "projectId": {
		      "required": true,
		    },
		    "region": {
		      "default": "fr-par",
		    },
		    "secretKey": {
		      "required": true,
		      "secret": true,
		    },
		  },
		}
	`);
});

describe("HashiCorp Vault", () => {
	const vault = client("hashicorp");
	const config = {
		url: "https://vault.example.com//",
		token: "hvs.token",
		namespace: "team-a",
		mount: "kv 2",
	};
	const secrets: Record<string, Record<string, unknown>> = {
		"/v1/kv%202/data/app/prod": {
			DB: "postgres://x",
			PORT: 5432,
			OBJ: { a: 1 },
		},
		"/v1/kv%202/data/other%20path/x%3Ay": { KEY: "value", NOTHING: null },
		"/v1/kv%202/data/top": {},
	};
	const lists: Record<string, string[]> = {
		"/v1/kv%202/metadata": ["app/", "top", "broken"],
		"/v1/kv%202/metadata/app": ["prod", "deep/"],
		"/v1/kv%202/metadata/app/deep": [],
	};
	const serve: Handler = ({ url, path }) => {
		if (url.searchParams.get("list") === "true") {
			return lists[path]
				? { json: { data: { keys: lists[path] } } }
				: undefined;
		}
		return secrets[path]
			? { json: { data: { data: secrets[path] } } }
			: undefined;
	};

	test("fields are read from each path once", async () => {
		handler = serve;
		expect(
			await vault.getSecrets(config, [
				"app/prod:DB",
				"other path/x:y:KEY",
				"app/prod:PORT",
				"app/prod:OBJ",
			]),
		).toEqual({
			"app/prod:DB": "postgres://x",
			"app/prod:PORT": "5432",
			"app/prod:OBJ": '{"a":1}',
			"other path/x:y:KEY": "value",
		});
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://vault.example.com/v1/kv%202/data/app/prod | {"X-Vault-Token":"hvs.token","X-Vault-Namespace":"team-a"}",
			  "GET https://vault.example.com/v1/kv%202/data/other%20path/x%3Ay | {"X-Vault-Token":"hvs.token","X-Vault-Namespace":"team-a"}",
			]
		`);
		const { namespace: _, ...bare } = config;
		log = [];
		await vault.getSecrets(bare, ["app/prod:DB"]);
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://vault.example.com/v1/kv%202/data/app/prod | {"X-Vault-Token":"hvs.token"}",
			]
		`);
		expect(await vault.getSecrets(config, [])).toEqual({});
	});

	test("references it cannot read", async () => {
		handler = serve;
		for (const ref of ["nofield", ":FIELD", "path:"]) {
			expect(await message(() => vault.getSecrets(config, [ref]))).toBe(
				`Invalid HashiCorp Vault reference "${ref}": expected format <path>:<field> (e.g. myapp/prod:DB_PASSWORD)`,
			);
		}
		expect(log).toEqual([]);
		expect(
			await message(() => vault.getSecrets(config, ["app/prod:MISSING"])),
		).toBe('HashiCorp Vault: field "MISSING" not found in secret "app/prod"');
		expect(
			await message(() => vault.getSecrets(config, ["other path/x:y:NOTHING"])),
		).toBe(
			'HashiCorp Vault: field "NOTHING" not found in secret "other path/x:y"',
		);
		expect(await message(() => vault.getSecrets(config, ["gone:KEY"]))).toBe(
			'HashiCorp Vault: failed to read secret at "gone" (status 404)',
		);
	});

	test("the connection test looks the token up; names are found by walking the mount", async () => {
		handler = ({ path }) =>
			path === "/v1/auth/token/lookup-self" ? { json: {} } : undefined;
		expect(await vault.testConnection(config)).toBeUndefined();
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://vault.example.com/v1/auth/token/lookup-self | {"X-Vault-Token":"hvs.token","X-Vault-Namespace":"team-a"}",
			]
		`);
		handler = () => ({ status: 403, text: "permission denied" });
		expect(await message(() => vault.testConnection(config))).toBe(
			"HashiCorp Vault: token validation failed (status 403)",
		);

		log = [];
		handler = serve;
		expect(await vault.listSecretNames(config)).toEqual([
			"app/prod:DB",
			"app/prod:PORT",
			"app/prod:OBJ",
			"top",
			"broken",
		]);
		expect(log.map((line) => line.split(" | ")[0])).toMatchInlineSnapshot(`
			[
			  "GET https://vault.example.com/v1/kv%202/metadata?list=true",
			  "GET https://vault.example.com/v1/kv%202/metadata/app?list=true",
			  "GET https://vault.example.com/v1/kv%202/data/app/prod",
			  "GET https://vault.example.com/v1/kv%202/metadata/app/deep?list=true",
			  "GET https://vault.example.com/v1/kv%202/data/top",
			  "GET https://vault.example.com/v1/kv%202/data/broken",
			]
		`);

		// Folders nest five levels at most, and 200 names are enough.
		handler = ({ url }) =>
			url.searchParams.get("list") === "true"
				? { json: { data: { keys: ["d/"] } } }
				: undefined;
		log = [];
		expect(await vault.listSecretNames(config)).toEqual([]);
		expect(log).toHaveLength(5);
		handler = ({ url }) =>
			url.searchParams.get("list") === "true"
				? {
						json: {
							data: { keys: Array.from({ length: 150 }, (_, i) => `s${i}`) },
						},
					}
				: { json: { data: { data: { A: "1", B: "2" } } } };
		const names = await vault.listSecretNames(config);
		expect(names).toHaveLength(200);
		expect(names.at(-1)).toBe("s99:B");
	});
});

describe("Infisical", () => {
	const infisical = client("infisical");
	const config = {
		siteUrl: "https://app.infisical.example/",
		clientId: "client-1",
		clientSecret: "client-secret",
		projectId: "proj-1",
		environmentSlug: "prod",
		secretPath: "/base/",
	};
	const serve: Handler = ({ method, url }) => {
		if (method === "POST") return { json: { accessToken: "access-1" } };
		const secretPath = url.searchParams.get("secretPath");
		if (secretPath === "/base/") {
			return {
				json: {
					secrets: [
						{ secretKey: "LOCAL", secretValue: "local" },
						{ secretKey: "BOTH", secretValue: "mine" },
					],
					imports: [
						{
							secrets: [
								{ secretKey: "BOTH", secretValue: "imported" },
								{ secretKey: "SHARED", secretValue: "first" },
							],
						},
						{ secrets: [{ secretKey: "SHARED", secretValue: "second" }] },
						{},
					],
				},
			};
		}
		if (secretPath === "/base/ext/sentry")
			return { json: { secrets: [{ secretKey: "DSN", secretValue: "" }] } };
		if (secretPath === "/abs") return { json: {} };
		return { status: 403, text: "" };
	};

	test("logs in once, then reads each folder once", async () => {
		handler = serve;
		expect(
			await infisical.getSecrets(config, [
				"LOCAL",
				"BOTH",
				"SHARED",
				"ext/sentry:DSN",
			]),
		).toEqual({
			LOCAL: "local",
			BOTH: "mine",
			SHARED: "second",
			"ext/sentry:DSN": "",
		});
		expect(log).toMatchInlineSnapshot(`
			[
			  "POST https://app.infisical.example/api/v1/auth/universal-auth/login | {"Content-Type":"application/json"} | {"clientId":"client-1","clientSecret":"client-secret"}",
			  "GET https://app.infisical.example/api/v3/secrets/raw?workspaceId=proj-1&environment=prod&secretPath=%2Fbase%2F&expandSecretReferences=true&include_imports=true | {"Authorization":"Bearer access-1"}",
			  "GET https://app.infisical.example/api/v3/secrets/raw?workspaceId=proj-1&environment=prod&secretPath=%2Fbase%2Fext%2Fsentry&expandSecretReferences=true&include_imports=true | {"Authorization":"Bearer access-1"}",
			]
		`);
		log = [];
		expect(await infisical.testConnection(config)).toBeUndefined();
		expect(await infisical.listSecretNames(config)).toEqual([
			"BOTH",
			"SHARED",
			"LOCAL",
		]);
		expect(log).toHaveLength(4);
	});

	test("references and failures", async () => {
		handler = serve;
		for (const ref of [":KEY", "folder:"]) {
			expect(await message(() => infisical.getSecrets(config, [ref]))).toBe(
				`Invalid Infisical reference "${ref}": expected format <path>:<KEY> (e.g. external/sentry:SENTRY_DSN)`,
			);
		}
		expect(log).toEqual([]);
		expect(await message(() => infisical.getSecrets(config, ["MISSING"]))).toBe(
			'Infisical: secret "MISSING" not found in environment "prod"',
		);
		expect(
			await message(() => infisical.getSecrets(config, ["/abs:KEY"])),
		).toBe('Infisical: secret "KEY" not found at "/abs" in environment "prod"');
		expect(
			await message(() => infisical.getSecrets(config, ["nope:KEY"])),
		).toBe('Infisical: failed to fetch secrets at "/base/nope" (status 403)');
		handler = () => ({ status: 401, text: "" });
		expect(await message(() => infisical.testConnection(config))).toBe(
			"Infisical: authentication failed (status 401)",
		);
		handler = () => ({ json: {} });
		expect(await message(() => infisical.listSecretNames(config))).toBe(
			"Infisical: no access token returned",
		);
	});
});

describe("Doppler", () => {
	const doppler = client("doppler");
	const config = {
		serviceToken: "dp.st.token",
		project: "shop",
		config: "prd",
	};

	test("one download answers everything", async () => {
		handler = () => ({ json: { A: "1", B: "two" } });
		expect(await doppler.getSecrets(config, ["B", "A"])).toEqual({
			B: "two",
			A: "1",
		});
		expect(
			await doppler.listSecretNames({ serviceToken: "dp.st.token" }),
		).toEqual(["A", "B"]);
		expect(await doppler.testConnection(config)).toBeUndefined();
		expect(log.slice(0, 2)).toMatchInlineSnapshot(`
			[
			  "GET https://api.doppler.com/v3/configs/config/secrets/download?format=json&project=shop&config=prd | {"Authorization":"Bearer dp.st.token","Accept":"application/json"}",
			  "GET https://api.doppler.com/v3/configs/config/secrets/download?format=json | {"Authorization":"Bearer dp.st.token","Accept":"application/json"}",
			]
		`);
		expect(await message(() => doppler.getSecrets(config, ["A", "C"]))).toBe(
			'Doppler: secret "C" not found in this config',
		);
		handler = () => ({
			status: 401,
			json: { messages: ["Invalid token", "Try again"] },
		});
		expect(await message(() => doppler.testConnection(config))).toBe(
			"Doppler: failed to fetch secrets (status 401: Invalid token, Try again)",
		);
		handler = () => ({ status: 500, text: "oops" });
		expect(await message(() => doppler.testConnection(config))).toBe(
			"Doppler: failed to fetch secrets (status 500)",
		);
	});
});

describe("Azure Key Vault", () => {
	const azure = client("azure");
	const config = {
		vaultUri: "https://kv.vault.example/",
		tenantId: "tenant/1",
		clientId: "client-1",
		clientSecret: "s&cret",
	};
	const token: Handler = ({ method }) =>
		method === "POST" ? { json: { access_token: "aad-token" } } : undefined;

	test("a client-credentials token, then one read per secret", async () => {
		handler = (request) =>
			token(request) ??
			(request.path === "/secrets/db%20url"
				? { json: { value: "postgres://x" } }
				: undefined) ??
			(request.path === "/secrets/empty" ? { json: {} } : undefined) ??
			(request.path === "/secrets/locked"
				? { status: 403, text: "" }
				: undefined);
		expect(await azure.getSecrets(config, ["db url"])).toEqual({
			"db url": "postgres://x",
		});
		expect(log).toMatchInlineSnapshot(`
			[
			  "POST https://login.microsoftonline.com/tenant%2F1/oauth2/v2.0/token | {"Content-Type":"application/x-www-form-urlencoded"} | grant_type=client_credentials&client_id=client-1&client_secret=s%26cret&scope=https%3A%2F%2Fvault.azure.net%2F.default",
			  "GET https://kv.vault.example/secrets/db%20url?api-version=7.4 | {"Authorization":"Bearer aad-token"}",
			]
		`);
		expect(await message(() => azure.getSecrets(config, ["missing"]))).toBe(
			'Azure Key Vault: secret "missing" not found',
		);
		expect(await message(() => azure.getSecrets(config, ["locked"]))).toBe(
			'Azure Key Vault: failed to read secret "locked" (status 403)',
		);
		expect(await message(() => azure.getSecrets(config, ["empty"]))).toBe(
			'Azure Key Vault: secret "empty" has no value',
		);
	});

	test("the connection test and the name listing", async () => {
		handler = (request) => {
			const next = request.url.searchParams.get("page");
			if (request.method === "POST") return token(request);
			if (next === "3") return { status: 500, text: "" };
			return {
				json: {
					value: [
						{ id: `https://kv.vault.example/secrets/name-${next ?? 1}` },
						{ id: "" },
					],
					nextLink: `https://kv.vault.example/secrets?page=${Number(next ?? 1) + 1}`,
				},
			};
		};
		expect(await azure.testConnection(config)).toBeUndefined();
		expect(log[1]).toMatchInlineSnapshot(
			`"GET https://kv.vault.example/secrets?api-version=7.4&maxresults=1 | {"Authorization":"Bearer aad-token"}"`,
		);
		log = [];
		expect(await azure.listSecretNames(config)).toEqual(["name-1", "name-2"]);
		expect(log.map((line) => line.split(" | ")[0])).toMatchInlineSnapshot(`
			[
			  "POST https://login.microsoftonline.com/tenant%2F1/oauth2/v2.0/token",
			  "GET https://kv.vault.example/secrets?api-version=7.4&maxresults=25",
			  "GET https://kv.vault.example/secrets?page=2",
			  "GET https://kv.vault.example/secrets?page=3",
			]
		`);

		handler = (request) =>
			token(request) ?? {
				json: {
					value: Array.from({ length: 150 }, (_, i) => ({
						id: `x/secrets/s${i}`,
					})),
					nextLink: "https://kv.vault.example/secrets?again",
				},
			};
		expect(await azure.listSecretNames(config)).toHaveLength(200);

		handler = (request) => token(request) ?? { status: 403, text: "" };
		expect(await message(() => azure.testConnection(config))).toBe(
			"Azure Key Vault: cannot list secrets (status 403)",
		);
		expect(await azure.listSecretNames(config)).toEqual([]);
		handler = () => ({
			status: 401,
			json: {
				error_description: "AADSTS7000215: Invalid client secret.\nTrace ID: 1",
			},
		});
		expect(await message(() => azure.testConnection(config))).toBe(
			"Azure Key Vault: authentication failed (status 401: AADSTS7000215: Invalid client secret.)",
		);
		handler = () => ({ status: 400, text: "bad" });
		expect(await message(() => azure.getSecrets(config, ["x"]))).toBe(
			"Azure Key Vault: authentication failed (status 400)",
		);
		handler = () => ({ json: {} });
		expect(await message(() => azure.listSecretNames(config))).toBe(
			"Azure Key Vault: no access token returned",
		);
	});
});

describe("Scaleway Secret Manager", () => {
	const scaleway = client("scaleway");
	const config = {
		region: "fr-par",
		projectId: "proj-1",
		secretKey: "scw-secret",
		apiUrl: "https://api.scaleway.example/",
	};
	const encoded = (text: string) =>
		btoa(String.fromCharCode(...new TextEncoder().encode(text)));

	test("a reference is a name, a folder and an optional field", () => {
		expect(parseScalewayRef("name")).toEqual({
			path: "/",
			name: "name",
			field: null,
		});
		expect(parseScalewayRef("a/b/name:field")).toEqual({
			path: "/a/b",
			name: "name",
			field: "field",
		});
		expect(parseScalewayRef("/name:")).toEqual({
			path: "/",
			name: "name",
			field: "",
		});
		expect(parseScalewayRef("a//name")).toEqual({
			path: "/a",
			name: "name",
			field: null,
		});
		expect(() => parseScalewayRef("folder/")).toThrow(
			'Invalid Scaleway Secret Manager reference "folder/": expected format <name> or <folder>/<name>[:field]',
		);
		expect(() => parseScalewayRef(":field")).toThrow(/Invalid Scaleway/);
	});

	test("each secret is accessed once; fields come out of a JSON payload", async () => {
		handler = ({ url }) => {
			const name = url.searchParams.get("secret_name");
			if (name === "plain") return { json: { data: encoded("héllo") } };
			if (name === "json")
				return {
					json: { data: encoded('{"user":"u","port":5432,"none":null}') },
				};
			if (name === "disabled") return { json: {} };
			return undefined;
		};
		expect(
			await scaleway.getSecrets(config, [
				"plain",
				"db/json:user",
				"db/json:port",
				"db/json",
			]),
		).toEqual({
			plain: "héllo",
			"db/json:user": "u",
			"db/json:port": "5432",
			"db/json": '{"user":"u","port":5432,"none":null}',
		});
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://api.scaleway.example/secret-manager/v1beta1/regions/fr-par/secrets-by-path/versions/latest_enabled/access?project_id=proj-1&secret_name=plain&secret_path=%2F | {"X-Auth-Token":"scw-secret","Accept":"application/json"}",
			  "GET https://api.scaleway.example/secret-manager/v1beta1/regions/fr-par/secrets-by-path/versions/latest_enabled/access?project_id=proj-1&secret_name=json&secret_path=%2Fdb | {"X-Auth-Token":"scw-secret","Accept":"application/json"}",
			]
		`);
		expect(
			await message(() => scaleway.getSecrets(config, ["plain:user"])),
		).toBe(
			'Scaleway Secret Manager: secret "plain" is not JSON, cannot extract field "user"',
		);
		expect(
			await message(() => scaleway.getSecrets(config, ["db/json:none"])),
		).toBe('Scaleway Secret Manager: field "none" not found in secret "json"');
		expect(await message(() => scaleway.getSecrets(config, ["x/gone"]))).toBe(
			'Scaleway Secret Manager: secret "gone" not found in path "/x"',
		);
		expect(await message(() => scaleway.getSecrets(config, ["disabled"]))).toBe(
			'Scaleway Secret Manager: secret "disabled" has no enabled version',
		);
	});

	test("the connection test, the name listing and failures", async () => {
		handler = ({ url }) => {
			const page = url.searchParams.get("page");
			if (page === "1") {
				return {
					json: {
						secrets: [
							{ name: "root" },
							{ name: "nested", path: "/a/b/" },
							...Array.from({ length: 98 }, (_, i) => ({
								name: `s${i}`,
								path: "/",
							})),
						],
					},
				};
			}
			return { json: { secrets: [{ name: "last", path: "/z" }] } };
		};
		expect(await scaleway.testConnection(config)).toBeUndefined();
		const names = await scaleway.listSecretNames(config);
		expect(names).toHaveLength(101);
		expect([names[0], names[1], names[100]]).toEqual([
			"root",
			"a/b/nested",
			"z/last",
		]);
		expect(log.map((line) => line.split(" | ")[0])).toMatchInlineSnapshot(`
			[
			  "GET https://api.scaleway.example/secret-manager/v1beta1/regions/fr-par/secrets?project_id=proj-1&page_size=1",
			  "GET https://api.scaleway.example/secret-manager/v1beta1/regions/fr-par/secrets?project_id=proj-1&page=1&page_size=100",
			  "GET https://api.scaleway.example/secret-manager/v1beta1/regions/fr-par/secrets?project_id=proj-1&page=2&page_size=100",
			]
		`);
		handler = () => ({
			json: {
				secrets: Array.from({ length: 100 }, (_, i) => ({ name: `s${i}` })),
			},
		});
		expect(await scaleway.listSecretNames(config)).toHaveLength(500);

		handler = () => ({
			status: 401,
			json: { message: "authentication is denied" },
		});
		expect(await message(() => scaleway.testConnection(config))).toBe(
			"Scaleway Secret Manager: authentication failed (status 401: authentication is denied)",
		);
		handler = () => ({ status: 403, json: { error: "forbidden" } });
		expect(await message(() => scaleway.getSecrets(config, ["x"]))).toBe(
			"Scaleway Secret Manager: authentication failed (status 403: forbidden)",
		);
		handler = () => ({ status: 404, text: "" });
		expect(await message(() => scaleway.testConnection(config))).toBe(
			"Scaleway Secret Manager: request failed (status 404)",
		);
		handler = () => ({ status: 500, text: "boom" });
		expect(await message(() => scaleway.listSecretNames(config))).toBe(
			"Scaleway Secret Manager: request failed (status 500)",
		);
	});
});

describe("Phase", () => {
	const phase = client("phase");
	const config = {
		token: "  bearer  ServiceAccount   pss_service:v2:abc ",
		appId: "app-1",
		env: "Production",
		path: "",
		apiUrl: "https://api.phase.example/",
	};

	test("the pasted token is sent with one scheme", async () => {
		handler = ({ path }) =>
			path === "/v1/secrets/"
				? {
						json: [
							{ key: "A", value: "1" },
							{ key: "B", value: "two" },
						],
					}
				: { json: { sseEnabled: true } };
		expect(await phase.getSecrets(config, ["B"])).toEqual({ B: "two" });
		expect(
			await phase.testConnection({
				...config,
				path: "/backend",
				token: "pss_service:v2:abc",
			}),
		).toBeUndefined();
		expect(await phase.listSecretNames(config)).toEqual(["A", "B"]);
		expect(log).toMatchInlineSnapshot(`
			[
			  "GET https://api.phase.example/v1/secrets/?app_id=app-1&env=Production&path=%2F | {"Authorization":"Bearer ServiceAccount pss_service:v2:abc","Accept":"application/json"}",
			  "GET https://api.phase.example/v1/apps/app-1/ | {"Authorization":"Bearer ServiceAccount pss_service:v2:abc","Accept":"application/json"}",
			  "GET https://api.phase.example/v1/secrets/?app_id=app-1&env=Production&path=%2Fbackend | {"Authorization":"Bearer ServiceAccount pss_service:v2:abc","Accept":"application/json"}",
			  "GET https://api.phase.example/v1/secrets/?app_id=app-1&env=Production&path=%2F | {"Authorization":"Bearer ServiceAccount pss_service:v2:abc","Accept":"application/json"}",
			]
		`);
		expect(await message(() => phase.getSecrets(config, ["C"]))).toBe(
			'Phase: secret "C" not found in environment "Production"',
		);
	});

	test("failures", async () => {
		handler = () => ({ json: { sseEnabled: false } });
		expect(await message(() => phase.testConnection(config))).toBe(
			"Phase: enable Server-side Encryption (SSE) on this Phase App to use the REST secrets API",
		);
		handler = () => ({ status: 401, json: { error: "Invalid token" } });
		expect(await message(() => phase.testConnection(config))).toBe(
			"Phase: authentication failed (status 401: Invalid token)",
		);
		handler = () => ({ status: 403, json: { message: "Forbidden" } });
		expect(await message(() => phase.listSecretNames(config))).toBe(
			"Phase: authentication failed (status 403: Forbidden)",
		);
		handler = () => ({ status: 500, text: "boom" });
		expect(await message(() => phase.getSecrets(config, ["A"]))).toBe(
			"Phase: request failed (status 500)",
		);
		handler = () => ({ json: null });
		expect(await phase.listSecretNames(config)).toEqual([]);
	});
});
