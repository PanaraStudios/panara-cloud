import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../_generated/api";
import { setup } from "../test.setup";
import { setHostResolverForTests } from "./lib/fetch";
import { publicLookup } from "./lib/nodeConnect";

type Input = Record<string, unknown>;

// A stand-in for the AWS SDK: it records the clients that are made and what
// is sent, and answers from the test.
const aws = vi.hoisted(() => {
	const state = {
		clients: [] as { service: string; config: unknown }[],
		sent: [] as { command: string; input: Record<string, unknown> }[],
		answer: (
			_command: string,
			_input: Record<string, unknown>,
		): unknown => ({}),
	};
	const client = (service: string) =>
		class {
			constructor(config: unknown) {
				state.clients.push({ service, config });
			}
			async send(sent: { name: string; input: Record<string, unknown> }) {
				// The paginator reuses one input object, so what was sent is copied.
				const input = { ...sent.input };
				state.sent.push({ command: sent.name, input });
				return state.answer(sent.name, input);
			}
		};
	const command = (name: string) =>
		class {
			name = name;
			constructor(public input: Record<string, unknown>) {}
		};
	return { state, client, command };
});

vi.mock("@aws-sdk/client-secrets-manager", () => ({
	SecretsManagerClient: aws.client("secrets-manager"),
	GetSecretValueCommand: aws.command("GetSecretValue"),
	ListSecretsCommand: aws.command("ListSecrets"),
}));

vi.mock("@aws-sdk/client-ssm", () => {
	const DescribeParametersCommand = aws.command("DescribeParameters");
	return {
		SSMClient: aws.client("ssm"),
		GetParametersCommand: aws.command("GetParameters"),
		DescribeParametersCommand,
		// Pages the way the SDK's paginator does: one input object whose token
		// and page size are set before each request.
		paginateDescribeParameters: async function* (
			{
				client,
				pageSize,
			}: {
				client: { send(command: unknown): Promise<{ NextToken?: string }> };
				pageSize: number;
			},
			input: Record<string, unknown>,
		) {
			let token = input.NextToken;
			do {
				input.NextToken = token;
				input.MaxResults = input.MaxResults ?? pageSize;
				const page = await client.send(new DescribeParametersCommand(input));
				yield page;
				token = page.NextToken;
			} while (token);
		},
	};
});

const keys = {
	region: "eu-west-1",
	accessKeyId: "AKIAEXAMPLE",
	secretAccessKey: "aws-secret",
};

type Provider = Parameters<typeof run>[0];
type Op = Parameters<typeof run>[1];

const run = (
	providerType:
		| "aws"
		| "aws-parameter-store"
		| "hashicorp"
		| "doppler"
		| "scaleway",
	op: "getSecrets" | "testConnection" | "listSecretNames",
	refs?: string[],
	config: Record<string, string> = keys,
) =>
	setup().action(internal.platform.vaultNode.run, {
		providerType,
		config,
		op,
		...(refs ? { refs } : {}),
	});

const failure = async (
	providerType: Provider,
	op: Op,
	refs?: string[],
	config?: Record<string, string>,
) => {
	try {
		await run(providerType, op, refs, config);
	} catch (error) {
		expect(error).toBeInstanceOf(ConvexError);
		return (error as ConvexError<string>).data;
	}
	return "no error";
};

const named = (name: string, message: string) =>
	Object.assign(new Error(message), { name });

const guarded = {
	httpAgent: { lookup: publicLookup },
	httpsAgent: { lookup: publicLookup },
};

beforeEach(() => {
	aws.state.clients.length = 0;
	aws.state.sent.length = 0;
	aws.state.answer = () => ({});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	setHostResolverForTests(null);
});

describe("how the SDK clients are set up", () => {
	test("without an endpoint the SDK's sockets open with the checking lookup", async () => {
		await run("aws", "testConnection");
		await run("aws-parameter-store", "testConnection", undefined, {
			...keys,
			endpoint: "",
		});
		expect(aws.state.clients).toEqual([
			{
				service: "secrets-manager",
				config: {
					region: "eu-west-1",
					credentials: {
						accessKeyId: "AKIAEXAMPLE",
						secretAccessKey: "aws-secret",
					},
					requestHandler: guarded,
				},
			},
			{
				service: "ssm",
				config: {
					region: "eu-west-1",
					credentials: {
						accessKeyId: "AKIAEXAMPLE",
						secretAccessKey: "aws-secret",
					},
					requestHandler: guarded,
				},
			},
		]);
		const [first] = aws.state.clients as {
			config: { requestHandler: typeof guarded };
		}[];
		expect(first?.config.requestHandler.httpAgent.lookup).toBe(publicLookup);
		expect(first?.config.requestHandler.httpsAgent.lookup).toBe(publicLookup);
	});

	test("a public endpoint is passed on and still gets the checking lookup", async () => {
		const config = {
			...keys,
			endpoint: "https://secrets.example.com:8443/aws",
		};
		await run("aws", "listSecretNames", undefined, config);
		await run("aws-parameter-store", "getSecrets", [], config);
		expect(aws.state.clients.map((made) => made.config)).toEqual([
			{
				region: "eu-west-1",
				credentials: {
					accessKeyId: "AKIAEXAMPLE",
					secretAccessKey: "aws-secret",
				},
				endpoint: "https://secrets.example.com:8443/aws",
				requestHandler: guarded,
			},
			{
				region: "eu-west-1",
				credentials: {
					accessKeyId: "AKIAEXAMPLE",
					secretAccessKey: "aws-secret",
				},
				endpoint: "https://secrets.example.com:8443/aws",
				requestHandler: guarded,
			},
		]);
	});

	test("a host the administrator allowed is left to the SDK's own connection", async () => {
		vi.stubEnv(
			"PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS",
			"other.internal, localstack.internal:4566",
		);
		const config = { ...keys, endpoint: "http://localstack.internal:4566" };
		await run("aws", "testConnection", undefined, config);
		await run("aws-parameter-store", "testConnection", undefined, config);
		const expected = {
			region: "eu-west-1",
			credentials: {
				accessKeyId: "AKIAEXAMPLE",
				secretAccessKey: "aws-secret",
			},
			endpoint: "http://localstack.internal:4566",
		};
		expect(aws.state.clients.map((made) => made.config)).toEqual([
			expected,
			expected,
		]);
		expect(aws.state.clients[0]?.config).not.toHaveProperty("requestHandler");
	});

	test("an endpoint on a private network is refused before any client is made", async () => {
		const refused: string[] = [];
		for (const endpoint of [
			"http://169.254.169.254/latest",
			"http://localhost:4566",
			"https://10.0.0.8",
			"http://localstack.internal:4566",
			"http://vault",
		]) {
			for (const provider of ["aws", "aws-parameter-store"] as const) {
				for (const op of [
					"getSecrets",
					"testConnection",
					"listSecretNames",
				] as const) {
					const text = await failure(provider, op, ["a"], {
						...keys,
						endpoint,
					});
					expect(text).toContain("is on a private or internal network");
					refused.push(text);
				}
			}
		}
		expect(new Set(refused)).toMatchInlineSnapshot(`
			Set {
			  "169.254.169.254 is on a private or internal network, so Panara Cloud will not connect to it. The instance administrator can allow it: add 169.254.169.254 to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS (comma-separated hosts) in the Convex backend environment with "npx convex env set", as described in docs/install.md.",
			  "localhost is on a private or internal network, so Panara Cloud will not connect to it. The instance administrator can allow it: add localhost to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS (comma-separated hosts) in the Convex backend environment with "npx convex env set", as described in docs/install.md.",
			  "10.0.0.8 is on a private or internal network, so Panara Cloud will not connect to it. The instance administrator can allow it: add 10.0.0.8 to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS (comma-separated hosts) in the Convex backend environment with "npx convex env set", as described in docs/install.md.",
			  "localstack.internal is on a private or internal network, so Panara Cloud will not connect to it. The instance administrator can allow it: add localstack.internal to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS (comma-separated hosts) in the Convex backend environment with "npx convex env set", as described in docs/install.md.",
			  "vault is on a private or internal network, so Panara Cloud will not connect to it. The instance administrator can allow it: add vault to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS (comma-separated hosts) in the Convex backend environment with "npx convex env set", as described in docs/install.md.",
			}
		`);
		expect(
			await failure("aws", "testConnection", undefined, {
				...keys,
				endpoint: "not a url",
			}),
		).toBe("Invalid URL: not a url");
		expect(
			await failure("aws-parameter-store", "listSecretNames", undefined, {
				...keys,
				endpoint: "ftp://secrets.example.com",
			}),
		).toBe("Only http(s) endpoints are supported");
		expect(aws.state.clients).toEqual([]);
		expect(aws.state.sent).toEqual([]);
	});
});

describe("AWS Secrets Manager", () => {
	test("each secret is read once; a reference may name a field of a JSON secret", async () => {
		aws.state.answer = (_command, input) =>
			({
				db: { SecretString: "postgres://db" },
				"app/config": {
					SecretString: JSON.stringify({
						port: 5432,
						name: "shop",
						nested: { a: [1, 2] },
						off: false,
						"": "blank",
					}),
				},
				"a:b": { SecretString: '{"c":"deep"}' },
				empty: { SecretString: "" },
			})[input.SecretId as string];
		expect(
			await run("aws", "getSecrets", [
				"db",
				"app/config:name",
				"app/config:port",
				"app/config:nested",
				"app/config:off",
				"app/config:",
				"a:b:c",
				"empty",
				"db",
			]),
		).toEqual({
			values: [
				{ ref: "db", value: "postgres://db" },
				{ ref: "app/config:name", value: "shop" },
				{ ref: "app/config:port", value: "5432" },
				{ ref: "app/config:nested", value: '{"a":[1,2]}' },
				{ ref: "app/config:off", value: "false" },
				{ ref: "app/config:", value: "blank" },
				{ ref: "a:b:c", value: "deep" },
				{ ref: "empty", value: "" },
			],
		});
		expect(aws.state.sent).toEqual([
			{ command: "GetSecretValue", input: { SecretId: "db" } },
			{ command: "GetSecretValue", input: { SecretId: "app/config" } },
			{ command: "GetSecretValue", input: { SecretId: "a:b" } },
			{ command: "GetSecretValue", input: { SecretId: "empty" } },
		]);
		expect(aws.state.clients).toHaveLength(1);
	});

	test("names that Convex would refuse as keys come back as pairs, and no references ask for nothing", async () => {
		aws.state.answer = () => ({ SecretString: "v" });
		expect(
			await run("aws", "getSecrets", ["_hidden", "$money", "10", "2"]),
		).toMatchInlineSnapshot(`
			{
			  "values": [
			    {
			      "ref": "2",
			      "value": "v",
			    },
			    {
			      "ref": "10",
			      "value": "v",
			    },
			    {
			      "ref": "_hidden",
			      "value": "v",
			    },
			    {
			      "ref": "$money",
			      "value": "v",
			    },
			  ],
			}
		`);
		aws.state.sent.length = 0;
		expect(await run("aws", "getSecrets")).toEqual({ values: [] });
		expect(await run("aws", "getSecrets", [])).toEqual({ values: [] });
		expect(aws.state.sent).toEqual([]);
	});

	test("what cannot be read is said in words", async () => {
		expect(
			await failure("aws", "getSecrets", [
				"ok",
				"arn:aws:secretsmanager:eu-west-1:123456789012:secret:db-AbCdEf",
			]),
		).toBe(
			'Invalid AWS Secrets Manager reference "arn:aws:secretsmanager:eu-west-1:123456789012:secret:db-AbCdEf": use the secret name, not the ARN',
		);
		expect(aws.state.sent).toEqual([]);

		aws.state.answer = (_command, input) =>
			({
				binary: { SecretBinary: new Uint8Array([1]) },
				text: { SecretString: "plain" },
				list: { SecretString: "[1]" },
				json: { SecretString: '{"present":"x","gone":null}' },
			})[input.SecretId as string];
		expect(await failure("aws", "getSecrets", ["text", "binary"])).toBe(
			'AWS Secrets Manager: secret "binary" has no string value (binary secrets are not supported)',
		);
		expect(await failure("aws", "getSecrets", ["text:field"])).toBe(
			'AWS Secrets Manager: secret "text" is not JSON, cannot extract field "field"',
		);
		expect(await failure("aws", "getSecrets", ["json:missing"])).toBe(
			'AWS Secrets Manager: field "missing" not found in secret "json"',
		);
		expect(await failure("aws", "getSecrets", ["json:gone"])).toBe(
			'AWS Secrets Manager: field "gone" not found in secret "json"',
		);
		expect(await failure("aws", "getSecrets", ["list:0", "list:1"])).toBe(
			'AWS Secrets Manager: field "1" not found in secret "list"',
		);

		aws.state.answer = () => {
			throw named(
				"ResourceNotFoundException",
				"Secrets Manager can't find the specified secret.",
			);
		};
		expect(await failure("aws", "getSecrets", ["nope"])).toBe(
			"Secrets Manager can't find the specified secret.",
		);
		expect(await failure("aws", "testConnection")).toBe(
			"Secrets Manager can't find the specified secret.",
		);
		aws.state.answer = () => {
			throw "a bare string";
		};
		expect(await failure("aws", "listSecretNames")).toBe("a bare string");
	});

	test("the connection test asks for one secret", async () => {
		expect(await run("aws", "testConnection")).toEqual({});
		expect(aws.state.sent).toEqual([
			{ command: "ListSecrets", input: { MaxResults: 1 } },
		]);
	});

	test("names are listed page by page until there are five hundred", async () => {
		const page = (prefix: string, count: number, next?: string) => ({
			SecretList: [
				...Array.from({ length: count }, (_, index) => ({
					Name: `${prefix}${index}`,
				})),
				{ ARN: "nameless" },
				{ Name: "" },
			],
			NextToken: next,
		});
		aws.state.answer = (_command, input) =>
			input.NextToken === undefined
				? page("a", 2, "t2")
				: input.NextToken === "t2"
					? {}
					: undefined;
		expect(await run("aws", "listSecretNames")).toEqual({
			names: ["a0", "a1"],
		});
		expect(aws.state.sent).toEqual([
			{
				command: "ListSecrets",
				input: { MaxResults: 100, NextToken: undefined },
			},
			{ command: "ListSecrets", input: { MaxResults: 100, NextToken: "t2" } },
		]);

		// A page is never cut: listing stops after the page that reaches 500.
		aws.state.sent.length = 0;
		aws.state.answer = (_command, input) =>
			input.NextToken === undefined
				? page("a", 300, "t2")
				: input.NextToken === "t2"
					? page("b", 260, "t3")
					: page("c", 5, "t4");
		const { names } = await run("aws", "listSecretNames");
		expect(names).toHaveLength(560);
		expect(names?.at(0)).toBe("a0");
		expect(names?.at(-1)).toBe("b259");
		expect(aws.state.sent.map((sent) => sent.input.NextToken)).toEqual([
			undefined,
			"t2",
		]);
	});
});

describe("AWS Parameter Store", () => {
	test("parameters are read ten at a time, decrypted, and matched by name, ARN or selector", async () => {
		const refs = [
			"/app/db",
			"arn:aws:ssm:eu-west-1:123456789012:parameter/app/key",
			"/app/versioned:3",
			"/app/labelled:prod",
			"arn:aws:ssm:eu-west-1:123456789012:parameter/app/pinned:7",
			"/app/blank",
			...Array.from({ length: 17 }, (_, index) => `/bulk/${index}`),
		];
		const answers: Record<string, Input> = {
			"/app/db": { Name: "/app/db", Value: "postgres://db" },
			"arn:aws:ssm:eu-west-1:123456789012:parameter/app/key": {
				Name: "/app/key",
				ARN: "arn:aws:ssm:eu-west-1:123456789012:parameter/app/key",
				Value: "by-arn",
			},
			"/app/versioned:3": {
				Name: "/app/versioned",
				Selector: ":3",
				Value: "third",
			},
			"/app/labelled:prod": {
				Name: "/app/labelled",
				Selector: "/app/labelled:prod",
				Value: "labelled",
			},
			"arn:aws:ssm:eu-west-1:123456789012:parameter/app/pinned:7": {
				ARN: "arn:aws:ssm:eu-west-1:123456789012:parameter/app/pinned",
				Selector: ":7",
				Value: "pinned",
			},
			"/app/blank": { Name: "/app/blank", Value: "" },
		};
		aws.state.answer = (_command, input) => ({
			Parameters: [
				{ Name: "/not/asked", Value: "stray" },
				{ Value: "nameless" },
				...(input.Names as string[]).map(
					(name) => answers[name] ?? { Name: name, Value: `value of ${name}` },
				),
			],
		});
		const result = await run("aws-parameter-store", "getSecrets", [
			...refs,
			"/app/db",
			"/bulk/3",
		]);
		expect(result.values).toHaveLength(23);
		expect(result.values?.slice(0, 7)).toEqual([
			{ ref: "/app/db", value: "postgres://db" },
			{
				ref: "arn:aws:ssm:eu-west-1:123456789012:parameter/app/key",
				value: "by-arn",
			},
			{ ref: "/app/versioned:3", value: "third" },
			{ ref: "/app/labelled:prod", value: "labelled" },
			{
				ref: "arn:aws:ssm:eu-west-1:123456789012:parameter/app/pinned:7",
				value: "pinned",
			},
			{ ref: "/app/blank", value: "" },
			{ ref: "/bulk/0", value: "value of /bulk/0" },
		]);
		expect(result.values?.at(-1)).toEqual({
			ref: "/bulk/16",
			value: "value of /bulk/16",
		});
		expect(aws.state.sent).toEqual([
			{
				command: "GetParameters",
				input: { Names: refs.slice(0, 10), WithDecryption: true },
			},
			{
				command: "GetParameters",
				input: { Names: refs.slice(10, 20), WithDecryption: true },
			},
			{
				command: "GetParameters",
				input: { Names: refs.slice(20), WithDecryption: true },
			},
		]);
		expect(aws.state.clients).toHaveLength(1);
	});

	test("a parameter without a value, or one that did not come back, is named", async () => {
		aws.state.answer = (_command, input) => ({
			Parameters: (input.Names as string[])
				.filter((name) => name !== "/gone" && name !== "/also/gone")
				.map((name) =>
					name === "/empty" ? { Name: name } : { Name: name, Value: "v" },
				),
		});
		const many = Array.from({ length: 10 }, (_, index) => `/ok/${index}`);
		expect(
			await failure("aws-parameter-store", "getSecrets", [
				"/empty",
				...many,
				"/gone",
			]),
		).toBe('AWS Parameter Store: parameter "/empty" has no value');
		expect(aws.state.sent).toHaveLength(1);

		aws.state.sent.length = 0;
		expect(
			await failure("aws-parameter-store", "getSecrets", [
				...many,
				"/gone",
				"/also/gone",
			]),
		).toBe('AWS Parameter Store: parameter "/gone" not found');
		expect(aws.state.sent).toHaveLength(2);

		aws.state.answer = () => ({});
		expect(await failure("aws-parameter-store", "getSecrets", ["/a"])).toBe(
			'AWS Parameter Store: parameter "/a" not found',
		);
		expect(await run("aws-parameter-store", "getSecrets")).toEqual({
			values: [],
		});

		// A versioned answer does not satisfy the plain name, nor the reverse.
		aws.state.answer = () => ({
			Parameters: [{ Name: "/a", Selector: ":2", Value: "v" }],
		});
		expect(await failure("aws-parameter-store", "getSecrets", ["/a"])).toBe(
			'AWS Parameter Store: parameter "/a" not found',
		);
		aws.state.answer = () => ({ Parameters: [{ Name: "/a", Value: "v" }] });
		expect(await failure("aws-parameter-store", "getSecrets", ["/a:2"])).toBe(
			'AWS Parameter Store: parameter "/a:2" not found',
		);
	});

	test("the connection test describes one parameter under the saved path", async () => {
		for (const parameterPath of [
			undefined,
			"",
			"   ",
			"//",
			"/",
			" / ",
			"/app/prod",
			"  /app/prod//  ",
			"app",
		]) {
			expect(
				await run("aws-parameter-store", "testConnection", undefined, {
					...keys,
					...(parameterPath === undefined ? {} : { parameterPath }),
				}),
			).toEqual({});
		}
		const under = (path: string) => ({
			command: "DescribeParameters",
			input: {
				ParameterFilters: [
					{ Key: "Path", Option: "Recursive", Values: [path] },
				],
				MaxResults: 1,
			},
		});
		const everything = {
			command: "DescribeParameters",
			input: { MaxResults: 1 },
		};
		expect(aws.state.sent).toEqual([
			everything,
			everything,
			everything,
			everything,
			under("/"),
			under("/"),
			under("/app/prod"),
			under("/app/prod"),
			under("app"),
		]);
	});

	test("a refused describe says which permission is missing", async () => {
		const missing =
			"AWS Parameter Store: credentials were accepted, but connection testing and parameter discovery require ssm:DescribeParameters. Manual references can still work when ssm:GetParameters is allowed.";
		for (const name of ["AccessDeniedException", "AccessDenied"]) {
			aws.state.answer = () => {
				throw named(
					name,
					"User is not authorized to perform: ssm:DescribeParameters",
				);
			};
			expect(await failure("aws-parameter-store", "testConnection")).toBe(
				missing,
			);
			// Only the connection test rewords it.
			expect(await failure("aws-parameter-store", "listSecretNames")).toBe(
				"User is not authorized to perform: ssm:DescribeParameters",
			);
			expect(await failure("aws-parameter-store", "getSecrets", ["/a"])).toBe(
				"User is not authorized to perform: ssm:DescribeParameters",
			);
		}
		aws.state.answer = () => {
			throw named(
				"UnrecognizedClientException",
				"The security token is invalid.",
			);
		};
		expect(await failure("aws-parameter-store", "testConnection")).toBe(
			"The security token is invalid.",
		);
		aws.state.answer = () => {
			throw { name: "AccessDenied", message: "not an Error" };
		};
		expect(await failure("aws-parameter-store", "testConnection")).toBe(
			"[object Object]",
		);
	});

	test("names are listed fifty to a page and stop at exactly five hundred", async () => {
		const page = (prefix: string, count: number, next?: string) => ({
			Parameters: [
				{ ARN: "nameless" },
				...Array.from({ length: count }, (_, index) => ({
					Name: `/${prefix}/${index}`,
				})),
			],
			NextToken: next,
		});
		aws.state.answer = (_command, input) =>
			input.NextToken === undefined ? page("a", 2, "t2") : {};
		expect(
			await run("aws-parameter-store", "listSecretNames", undefined, {
				...keys,
				parameterPath: "/app/",
			}),
		).toEqual({ names: ["/a/0", "/a/1"] });
		expect(aws.state.sent).toEqual([
			{
				command: "DescribeParameters",
				input: {
					ParameterFilters: [
						{ Key: "Path", Option: "Recursive", Values: ["/app"] },
					],
					MaxResults: 50,
					NextToken: undefined,
				},
			},
			{
				command: "DescribeParameters",
				input: {
					ParameterFilters: [
						{ Key: "Path", Option: "Recursive", Values: ["/app"] },
					],
					MaxResults: 50,
					NextToken: "t2",
				},
			},
		]);

		aws.state.sent.length = 0;
		aws.state.answer = (_command, input) =>
			input.NextToken === undefined
				? page("a", 300, "t2")
				: input.NextToken === "t2"
					? page("b", 260, "t3")
					: page("c", 5);
		const { names } = await run("aws-parameter-store", "listSecretNames");
		expect(names).toHaveLength(500);
		expect(names?.at(-1)).toBe("/b/199");
		expect(aws.state.sent).toEqual([
			{
				command: "DescribeParameters",
				input: { MaxResults: 50, NextToken: undefined },
			},
			{
				command: "DescribeParameters",
				input: { MaxResults: 50, NextToken: "t2" },
			},
		]);
	});
});

describe("providers reached over fetch", () => {
	const requests: string[] = [];
	let reply: () => Response = () => new Response("{}");

	beforeEach(() => {
		requests.length = 0;
		setHostResolverForTests(async () => ["93.184.216.34"]);
		vi.stubGlobal("fetch", async (target: string, init: RequestInit = {}) => {
			requests.push(`${init.method ?? "GET"} ${target}`);
			return reply();
		});
	});

	test("the same action reads, tests and lists through their clients", async () => {
		const vault = {
			url: "https://vault.example.com",
			token: "hvs.token",
			mount: "secret",
		};
		reply = () => Response.json({ data: { data: { DB: "postgres://db" } } });
		expect(
			await run("hashicorp", "getSecrets", ["app/prod:DB"], vault),
		).toEqual({ values: [{ ref: "app/prod:DB", value: "postgres://db" }] });
		expect(await run("hashicorp", "getSecrets", undefined, vault)).toEqual({
			values: [],
		});

		reply = () => Response.json({ A: "1", B: "2" });
		expect(
			await run("doppler", "listSecretNames", undefined, {
				serviceToken: "dp.st.token",
			}),
		).toEqual({ names: ["A", "B"] });

		reply = () => new Response("{}");
		expect(
			await run("scaleway", "testConnection", undefined, {
				apiUrl: "https://api.scaleway.com",
				secretKey: "scw-secret",
				projectId: "11111111-2222-3333-4444-555555555555",
				region: "fr-par",
			}),
		).toEqual({});
		expect(requests).toMatchInlineSnapshot(`
			[
			  "GET https://vault.example.com/v1/secret/data/app/prod",
			  "GET https://api.doppler.com/v3/configs/config/secrets/download?format=json",
			  "GET https://api.scaleway.com/secret-manager/v1beta1/regions/fr-par/secrets?project_id=11111111-2222-3333-4444-555555555555&page_size=1",
			]
		`);
		expect(aws.state.clients).toEqual([]);
	});

	test("their failures reach the caller as a plain message", async () => {
		reply = () => new Response("permission denied", { status: 403 });
		const text = await failure("hashicorp", "testConnection", undefined, {
			url: "https://vault.example.com",
			token: "hvs.token",
		});
		expect(text).toMatchInlineSnapshot(
			`"HashiCorp Vault: token validation failed (status 403)"`,
		);
		expect(
			await failure("hashicorp", "testConnection", undefined, {
				url: "http://127.0.0.1:8200",
				token: "hvs.token",
			}),
		).toContain("is on a private or internal network");
	});
});
