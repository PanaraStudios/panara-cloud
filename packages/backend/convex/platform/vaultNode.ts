"use node";

import {
	GetSecretValueCommand,
	ListSecretsCommand,
	SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import {
	DescribeParametersCommand,
	GetParametersCommand,
	type Parameter,
	paginateDescribeParameters,
	SSMClient,
} from "@aws-sdk/client-ssm";
import { ConvexError, v } from "convex/values";
import { internalAction } from "../_generated/server";
import { vaultProviderType } from "../tables/platform";
import { assertAllowedEndpoint, isAllowedHost } from "./lib/fetch";
import { publicLookup } from "./lib/nodeConnect";
import {
	FETCH_VAULT_CLIENTS,
	type VaultConfig,
	type VaultProviderType,
} from "./lib/vaultClients";

// One provider with its saved config bound.
type Store = {
	read(refs: string[]): Promise<Record<string, string>>;
	check(): Promise<void>;
	names(): Promise<string[]>;
};

const MOST_NAMES = 500;

// The SDK opens its own connections, so the outbound guard is applied here:
// an endpoint override is a URL the tenant chose and must pass it, and the
// sockets open with the lookup that checks the address they connect to. Only
// an endpoint on a host the administrator allowed is left to the SDK.
const sdkSettings = (config: VaultConfig) => {
	const override = config.endpoint
		? assertAllowedEndpoint(config.endpoint)
		: null;
	const checked = { lookup: publicLookup };
	return {
		region: config.region,
		credentials: {
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
		},
		...(override ? { endpoint: config.endpoint } : {}),
		...(override && isAllowedHost(override)
			? {}
			: { requestHandler: { httpAgent: checked, httpsAgent: checked } }),
	};
};

// "name" asks for the whole secret, "name:field" for one field of a secret
// stored as JSON. The last colon separates the two.
const secretTarget = (ref: string) => {
	if (ref.startsWith("arn:")) {
		throw new ConvexError(
			`Invalid AWS Secrets Manager reference "${ref}": use the secret name, not the ARN`,
		);
	}
	const colon = ref.lastIndexOf(":");
	return colon === -1
		? { ref, secret: ref, field: null }
		: { ref, secret: ref.slice(0, colon), field: ref.slice(colon + 1) };
};

const fieldOf = (secret: string, text: string, field: string) => {
	let fields: Record<string, unknown>;
	try {
		fields = JSON.parse(text);
	} catch {
		throw new ConvexError(
			`AWS Secrets Manager: secret "${secret}" is not JSON, cannot extract field "${field}"`,
		);
	}
	const value = fields[field];
	if (value === undefined || value === null) {
		throw new ConvexError(
			`AWS Secrets Manager: field "${field}" not found in secret "${secret}"`,
		);
	}
	return typeof value === "string" ? value : JSON.stringify(value);
};

const secretsManager = (config: VaultConfig): Store => {
	const client = new SecretsManagerClient(sdkSettings(config));

	const textOf = async (secret: string) => {
		const { SecretString } = await client.send(
			new GetSecretValueCommand({ SecretId: secret }),
		);
		if (SecretString === undefined) {
			throw new ConvexError(
				`AWS Secrets Manager: secret "${secret}" has no string value (binary secrets are not supported)`,
			);
		}
		return SecretString;
	};

	async function* listed() {
		let token: string | undefined;
		do {
			const page = await client.send(
				new ListSecretsCommand({ MaxResults: 100, NextToken: token }),
			);
			yield page.SecretList ?? [];
			token = page.NextToken;
		} while (token);
	}

	return {
		async read(refs) {
			const targets = refs.map(secretTarget);
			const secrets = [...new Set(targets.map((target) => target.secret))];
			const texts = await Promise.all(secrets.map(textOf));
			const textBySecret = new Map(
				secrets.map((secret, index) => [secret, texts[index] as string]),
			);
			const values: Record<string, string> = {};
			for (const { ref, secret, field } of targets) {
				const text = textBySecret.get(secret) as string;
				values[ref] = field === null ? text : fieldOf(secret, text, field);
			}
			return values;
		},
		async check() {
			await client.send(new ListSecretsCommand({ MaxResults: 1 }));
		},
		// Whole pages: the page that reaches the limit is kept as it came.
		async names() {
			const names: string[] = [];
			for await (const page of listed()) {
				for (const { Name } of page) {
					if (Name) names.push(Name);
				}
				if (names.length >= MOST_NAMES) break;
			}
			return names;
		},
	};
};

// GetParameters takes at most ten names.
const NAMES_PER_REQUEST = 10;

const inRequests = (names: string[]) =>
	Array.from(
		{ length: Math.ceil(names.length / NAMES_PER_REQUEST) },
		(_, index) =>
			names.slice(index * NAMES_PER_REQUEST, (index + 1) * NAMES_PER_REQUEST),
	);

// The references one returned parameter answers: its name and its ARN, each
// with the version or label it was asked for with, if any. The selector comes
// back as ":3" or with the name in front.
const answeredBy = ({ Name, ARN, Selector }: Parameter) => {
	const bases = [Name, ARN].filter((base): base is string => Boolean(base));
	if (!Selector) return bases;
	const selector = (Name ? Selector.replace(`${Name}:`, "") : Selector).replace(
		/^:/,
		"",
	);
	return bases.map((base) => `${base}:${selector}`);
};

const underSavedPath = (config: VaultConfig) => {
	const saved = (config.parameterPath ?? "").trim();
	const path = saved === "/" ? saved : saved.replace(/\/+$/, "");
	return path
		? {
				ParameterFilters: [
					{ Key: "Path" as const, Option: "Recursive", Values: [path] },
				],
			}
		: {};
};

const describeRefused = (error: unknown) =>
	error instanceof Error &&
	(error.name === "AccessDeniedException" || error.name === "AccessDenied");

const parameterStore = (config: VaultConfig): Store => {
	const client = new SSMClient(sdkSettings(config));
	return {
		async read(refs) {
			const wanted = [...new Set(refs)];
			const values: Record<string, string> = {};
			for (const names of inRequests(wanted)) {
				const { Parameters } = await client.send(
					new GetParametersCommand({ Names: names, WithDecryption: true }),
				);
				for (const parameter of Parameters ?? []) {
					const answered = answeredBy(parameter);
					const ref = names.find((name) => answered.includes(name));
					if (ref === undefined) continue;
					if (parameter.Value === undefined) {
						throw new ConvexError(
							`AWS Parameter Store: parameter "${ref}" has no value`,
						);
					}
					values[ref] = parameter.Value;
				}
			}
			const missing = wanted.find((ref) => values[ref] === undefined);
			if (missing !== undefined) {
				throw new ConvexError(
					`AWS Parameter Store: parameter "${missing}" not found`,
				);
			}
			return values;
		},
		async check() {
			try {
				await client.send(
					new DescribeParametersCommand({
						...underSavedPath(config),
						MaxResults: 1,
					}),
				);
			} catch (error) {
				throw describeRefused(error)
					? new ConvexError(
							"AWS Parameter Store: credentials were accepted, but connection testing and parameter discovery require ssm:DescribeParameters. Manual references can still work when ssm:GetParameters is allowed.",
						)
					: error;
			}
		},
		async names() {
			const names: string[] = [];
			const pages = paginateDescribeParameters(
				{ client, pageSize: 50 },
				underSavedPath(config),
			);
			for await (const { Parameters } of pages) {
				for (const { Name } of Parameters ?? []) {
					if (!Name) continue;
					names.push(Name);
					if (names.length >= MOST_NAMES) return names;
				}
			}
			return names;
		},
	};
};

// The providers reached over fetch run in this runtime too: here their
// connection is made to the address the outbound guard checked.
const open = (type: VaultProviderType, config: VaultConfig): Store => {
	if (type === "aws") return secretsManager(config);
	if (type === "aws-parameter-store") return parameterStore(config);
	const client = FETCH_VAULT_CLIENTS[type];
	if (!client) throw new ConvexError(`Unsupported provider "${type}"`);
	return {
		read: (refs) => client.getSecrets(config, refs),
		check: () => client.testConnection(config),
		names: async () => (await client.listSecretNames?.(config)) ?? [],
	};
};

export const run = internalAction({
	args: {
		providerType: vaultProviderType,
		config: v.record(v.string(), v.string()),
		op: v.union(
			v.literal("getSecrets"),
			v.literal("testConnection"),
			v.literal("listSecretNames"),
		),
		refs: v.optional(v.array(v.string())),
	},
	handler: async (
		_ctx,
		{ providerType, config, op, refs = [] },
	): Promise<{
		// Values go back as pairs: a secret name may start with "_" or "$",
		// and Convex refuses those as object keys.
		values?: { ref: string; value: string }[];
		names?: string[];
	}> => {
		try {
			const store = open(providerType, config);
			switch (op) {
				case "getSecrets": {
					const values = await store.read(refs);
					return {
						values: Object.entries(values).map(([ref, value]) => ({
							ref,
							value,
						})),
					};
				}
				case "testConnection":
					await store.check();
					return {};
				case "listSecretNames":
					return { names: await store.names() };
			}
		} catch (error) {
			throw new ConvexError(
				error instanceof Error ? error.message : String(error),
			);
		}
	},
});
