import type { Infer } from "convex/values";
import { ConvexError } from "convex/values";
import type { vaultProviderType } from "../../tables/platform";
import { providerFetch } from "./fetch";
import type { ProviderSpec } from "./providerConfig";

export type VaultProviderType = Infer<typeof vaultProviderType>;
export type VaultConfig = Record<string, string>;

export interface VaultClient {
	getSecrets(
		config: VaultConfig,
		refs: string[],
	): Promise<Record<string, string>>;
	testConnection(config: VaultConfig): Promise<void>;
	listSecretNames?(config: VaultConfig): Promise<string[]>;
}

const mandatory = { required: true } as const;
const mandatoryUrl = { required: true, url: true } as const;
const credential = { required: true, secret: true } as const;

const awsAccount = {
	region: mandatory,
	accessKeyId: mandatory,
	secretAccessKey: credential,
	endpoint: { url: true },
} as const;

export const VAULT_SPECS: Record<VaultProviderType, ProviderSpec> = {
	hashicorp: {
		url: mandatoryUrl,
		token: credential,
		namespace: {},
		mount: { default: "secret" },
	},
	infisical: {
		siteUrl: { url: true, default: "https://app.infisical.com" },
		clientId: mandatory,
		clientSecret: credential,
		projectId: mandatory,
		environmentSlug: mandatory,
		secretPath: { default: "/" },
	},
	aws: awsAccount,
	"aws-parameter-store": {
		...awsAccount,
		parameterPath: {
			pattern: {
				regex: /^\//,
				message: "Parameter discovery path must start with /",
			},
		},
	},
	doppler: { serviceToken: credential, project: {}, config: {} },
	azure: {
		vaultUri: mandatoryUrl,
		tenantId: mandatory,
		clientId: mandatory,
		clientSecret: credential,
	},
	scaleway: {
		region: { default: "fr-par" },
		projectId: mandatory,
		secretKey: credential,
		apiUrl: { url: true, default: "https://api.scaleway.com" },
	},
	phase: {
		token: credential,
		appId: mandatory,
		env: mandatory,
		path: { default: "/" },
		apiUrl: { url: true, default: "https://api.phase.dev" },
	},
};

// ${{vault.<provider name>.<reference>}}, anywhere in a value.
export const VAULT_REF_REGEX = /\$\{\{vault\.([a-zA-Z0-9_-]+)\.([^}]+)\}\}/g;

export const findVaultReferences = (
	text: string,
): { provider: string; ref: string }[] =>
	Array.from(text.matchAll(VAULT_REF_REGEX), ([, provider, ref]) => ({
		provider: provider as string,
		ref: ref as string,
	}));

// An assignment with no environments covers every environment of its
// project, and a question about no environment in particular is about the
// project.
export const isVaultProviderAssigned = (
	assignments: { projectId: string; environmentIds: string[] }[],
	projectId: string,
	environmentId?: string,
) =>
	assignments.some(({ projectId: assigned, environmentIds }) => {
		if (assigned !== projectId) return false;
		if (!environmentId || environmentIds.length === 0) return true;
		return environmentIds.includes(environmentId);
	});

// A provider with its credentials: what a client does once it has them.
interface Vault {
	read(refs: string[]): Promise<Record<string, string>>;
	check(): Promise<void>;
	names(): Promise<string[]>;
}

const clientFor = (open: (config: VaultConfig) => Vault): VaultClient => ({
	getSecrets: async (config, refs) => open(config).read(refs),
	testConnection: async (config) => open(config).check(),
	listSecretNames: async (config) => open(config).names(),
});

const withoutTrailingSlashes = (text: string) => text.replace(/\/+$/, "");

// Splits at the last colon. Null when there is none.
const atLastColon = (text: string): [before: string, after: string] | null => {
	const colon = text.lastIndexOf(":");
	return colon < 0 ? null : [text.slice(0, colon), text.slice(colon + 1)];
};

// A stored value that is not text (a number, a nested object) is passed on
// as JSON.
const asText = (value: unknown) =>
	typeof value === "string" ? value : JSON.stringify(value);

const refsBy = (refs: string[], group: (ref: string) => string) => {
	const groups = new Map<string, string[]>();
	for (const ref of refs) {
		const key = group(ref);
		groups.set(key, [...(groups.get(key) ?? []), ref]);
	}
	return [...groups];
};

const selected = (
	secrets: Record<string, string>,
	refs: string[],
	missing: (ref: string) => string,
) => {
	const values: Record<string, string> = {};
	for (const ref of refs) {
		const value = secrets[ref];
		if (value === undefined) throw new ConvexError(missing(ref));
		values[ref] = value;
	}
	return values;
};

// What an error answer says about itself. One that is not JSON, or has no
// such field, says nothing.
const explained = async (
	response: Response,
	read: (body: Record<string, unknown>) => unknown,
): Promise<unknown> => {
	try {
		return read(await response.json()) || "";
	} catch {
		return "";
	}
};

const statusNote = (response: Response, detail: unknown) =>
	`(status ${response.status}${detail ? `: ${detail}` : ""})`;

const refusedOrFailed = (response: Response) =>
	response.status === 401 || response.status === 403
		? "authentication failed"
		: "request failed";

const HASHICORP_MAX_NAMES = 200;
const HASHICORP_MAX_FOLDER_DEPTH = 4;

// References are `<path>:<field>`, for the KV version 2 engine.
const hashicorpRef = (ref: string) => {
	const [path, field] = atLastColon(ref) ?? [];
	if (!path || !field) {
		throw new ConvexError(
			`Invalid HashiCorp Vault reference "${ref}": expected format <path>:<field> (e.g. myapp/prod:DB_PASSWORD)`,
		);
	}
	return { path, field };
};

const hashicorp = (config: VaultConfig): Vault => {
	const get = (path: string) => {
		const headers: Record<string, string> = { "X-Vault-Token": config.token };
		if (config.namespace) headers["X-Vault-Namespace"] = config.namespace;
		return providerFetch(`${withoutTrailingSlashes(config.url)}/v1/${path}`, {
			headers,
		});
	};

	const mount = () => encodeURIComponent(config.mount);
	const escaped = (path: string) =>
		path.split("/").map(encodeURIComponent).join("/");

	const fieldsAt = async (path: string): Promise<Record<string, unknown>> => {
		const response = await get(`${mount()}/data/${escaped(path)}`);
		if (!response.ok) {
			throw new ConvexError(
				`HashiCorp Vault: failed to read secret at "${path}" (status ${response.status})`,
			);
		}
		const body: { data?: { data?: Record<string, unknown> } } =
			await response.json();
		return body.data?.data ?? {};
	};

	// The entries of a folder; a sub-folder's name ends in "/". A folder that
	// cannot be listed counts as empty.
	const entriesOf = async (folder: string): Promise<string[]> => {
		const path = withoutTrailingSlashes(folder);
		const response = await get(
			`${mount()}/metadata${path ? `/${escaped(path)}` : ""}?list=true`,
		);
		if (!response.ok) return [];
		const body: { data?: { keys?: string[] } } = await response.json();
		return body.data?.keys ?? [];
	};

	// Every reference under a folder, depth first. A secret that cannot be
	// read, or has no fields, is offered by its path alone.
	async function* referencesUnder(
		folder: string,
		depth: number,
	): AsyncGenerator<string> {
		if (depth > HASHICORP_MAX_FOLDER_DEPTH) return;
		for (const entry of await entriesOf(folder)) {
			const path = `${folder}${entry}`;
			if (entry.endsWith("/")) {
				yield* referencesUnder(path, depth + 1);
				continue;
			}
			const fields = Object.keys(await fieldsAt(path).catch(() => ({})));
			if (fields.length === 0) yield path;
			for (const field of fields) yield `${path}:${field}`;
		}
	}

	return {
		async read(refs) {
			const byPath = refsBy(refs, (ref) => hashicorpRef(ref).path);
			const values: Record<string, string> = {};
			await Promise.all(
				byPath.map(async ([path, wanted]) => {
					const fields = await fieldsAt(path);
					for (const ref of wanted) {
						const { field } = hashicorpRef(ref);
						const value = fields[field];
						if (value === undefined || value === null) {
							throw new ConvexError(
								`HashiCorp Vault: field "${field}" not found in secret "${path}"`,
							);
						}
						values[ref] = asText(value);
					}
				}),
			);
			return values;
		},

		async check() {
			const response = await get("auth/token/lookup-self");
			if (!response.ok) {
				throw new ConvexError(
					`HashiCorp Vault: token validation failed (status ${response.status})`,
				);
			}
		},

		// Stopping the walk at the limit also stops its requests.
		async names() {
			const names: string[] = [];
			for await (const name of referencesUnder("", 0)) {
				names.push(name);
				if (names.length >= HASHICORP_MAX_NAMES) break;
			}
			return names;
		},
	};
};

// References are `KEY` for the configured folder, or `<folder>:KEY`. A dot
// cannot separate the two: Infisical allows dots in secret names.
const infisicalRef = (ref: string) => {
	const parts = atLastColon(ref);
	if (!parts) return { folder: null, key: ref };
	const [folder, key] = parts;
	if (!folder || !key) {
		throw new ConvexError(
			`Invalid Infisical reference "${ref}": expected format <path>:<KEY> (e.g. external/sentry:SENTRY_DSN)`,
		);
	}
	return { folder, key };
};

type InfisicalSecret = { secretKey: string; secretValue: string };

const infisical = (config: VaultConfig): Vault => {
	const site = () => withoutTrailingSlashes(config.siteUrl);

	const signIn = async () => {
		const response = await providerFetch(
			`${site()}/api/v1/auth/universal-auth/login`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					clientId: config.clientId,
					clientSecret: config.clientSecret,
				}),
			},
		);
		if (!response.ok) {
			throw new ConvexError(
				`Infisical: authentication failed (status ${response.status})`,
			);
		}
		const { accessToken }: { accessToken?: string } = await response.json();
		if (!accessToken) {
			throw new ConvexError("Infisical: no access token returned");
		}
		return accessToken;
	};

	// A folder given from the root is used as it is; any other is inside the
	// configured one.
	const pathOf = (folder: string | null) => {
		if (!folder) return config.secretPath;
		return folder.startsWith("/")
			? folder
			: `${withoutTrailingSlashes(config.secretPath)}/${folder}`;
	};

	const secretsAt = async (accessToken: string, secretPath: string) => {
		const query = new URLSearchParams({
			workspaceId: config.projectId,
			environment: config.environmentSlug,
			secretPath,
			// Otherwise a secret that refers to another arrives as "${...}".
			expandSecretReferences: "true",
			// Imports are left out unless asked for, and only this spelling asks:
			// `includeImports` is accepted and ignored.
			include_imports: "true",
		});
		const response = await providerFetch(
			`${site()}/api/v3/secrets/raw?${query}`,
			{ headers: { Authorization: `Bearer ${accessToken}` } },
		);
		if (!response.ok) {
			throw new ConvexError(
				`Infisical: failed to fetch secrets at "${secretPath}" (status ${response.status})`,
			);
		}
		const body: {
			secrets?: InfisicalSecret[];
			imports?: { secrets?: InfisicalSecret[] }[];
		} = await response.json();
		// Imports first, so a folder's own secret replaces an imported one of
		// the same name, as Infisical itself resolves them.
		const layers = [
			...(body.imports ?? []).map((imported) => imported.secrets ?? []),
			body.secrets ?? [],
		];
		const secrets: Record<string, string> = {};
		for (const { secretKey, secretValue } of layers.flat()) {
			secrets[secretKey] = secretValue;
		}
		return secrets;
	};

	const configured = async () => secretsAt(await signIn(), config.secretPath);

	return {
		async read(refs) {
			const byPath = refsBy(refs, (ref) => pathOf(infisicalRef(ref).folder));
			const accessToken = await signIn();
			const values: Record<string, string> = {};
			await Promise.all(
				byPath.map(async ([secretPath, wanted]) => {
					const secrets = await secretsAt(accessToken, secretPath);
					for (const ref of wanted) {
						const { folder, key } = infisicalRef(ref);
						const value = secrets[key];
						if (value === undefined) {
							const where = folder ? ` at "${secretPath}"` : "";
							throw new ConvexError(
								`Infisical: secret "${key}" not found${where} in environment "${config.environmentSlug}"`,
							);
						}
						values[ref] = value;
					}
				}),
			);
			return values;
		},

		async check() {
			await configured();
		},

		async names() {
			return Object.keys(await configured());
		},
	};
};

const doppler = (config: VaultConfig): Vault => {
	// A service token is tied to one config and needs neither parameter; a
	// wider token says which project and config it means.
	const download = async (): Promise<Record<string, string>> => {
		const query = new URLSearchParams({ format: "json" });
		for (const scope of ["project", "config"]) {
			if (config[scope]) query.set(scope, config[scope]);
		}
		const response = await providerFetch(
			`https://api.doppler.com/v3/configs/config/secrets/download?${query}`,
			{
				headers: {
					Authorization: `Bearer ${config.serviceToken}`,
					Accept: "application/json",
				},
			},
		);
		if (response.ok) return await response.json();
		const detail = await explained(response, (body) =>
			((body.messages ?? []) as string[]).join(", "),
		);
		throw new ConvexError(
			`Doppler: failed to fetch secrets ${statusNote(response, detail)}`,
		);
	};

	return {
		async read(refs) {
			return selected(
				await download(),
				refs,
				(ref) => `Doppler: secret "${ref}" not found in this config`,
			);
		},
		async check() {
			await download();
		},
		async names() {
			return Object.keys(await download());
		},
	};
};

const AZURE_MAX_NAMES = 200;

const azure = (config: VaultConfig): Vault => {
	const vault = () => withoutTrailingSlashes(config.vaultUri);
	const version = "api-version=7.4";

	const signIn = async () => {
		const response = await providerFetch(
			`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`,
			{
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "client_credentials",
					client_id: config.clientId,
					client_secret: config.clientSecret,
					scope: "https://vault.azure.net/.default",
				}).toString(),
			},
		);
		if (!response.ok) {
			// The description goes on with trace ids and timestamps on further
			// lines.
			const detail = await explained(
				response,
				(body) => ((body.error_description ?? "") as string).split("\n")[0],
			);
			throw new ConvexError(
				`Azure Key Vault: authentication failed ${statusNote(response, detail)}`,
			);
		}
		const { access_token }: { access_token?: string } = await response.json();
		if (!access_token) {
			throw new ConvexError("Azure Key Vault: no access token returned");
		}
		return { Authorization: `Bearer ${access_token}` };
	};

	return {
		async read(refs) {
			const headers = await signIn();
			const values: Record<string, string> = {};
			await Promise.all(
				refs.map(async (name) => {
					const response = await providerFetch(
						`${vault()}/secrets/${encodeURIComponent(name)}?${version}`,
						{ headers },
					);
					if (response.status === 404) {
						throw new ConvexError(
							`Azure Key Vault: secret "${name}" not found`,
						);
					}
					if (!response.ok) {
						throw new ConvexError(
							`Azure Key Vault: failed to read secret "${name}" (status ${response.status})`,
						);
					}
					const { value }: { value?: string } = await response.json();
					if (value === undefined) {
						throw new ConvexError(
							`Azure Key Vault: secret "${name}" has no value`,
						);
					}
					values[name] = value;
				}),
			);
			return values;
		},

		async check() {
			const headers = await signIn();
			const response = await providerFetch(
				`${vault()}/secrets?${version}&maxresults=1`,
				{ headers },
			);
			if (!response.ok) {
				throw new ConvexError(
					`Azure Key Vault: cannot list secrets (status ${response.status})`,
				);
			}
		},

		// A page names the next one. A page that fails ends the list with what
		// was found so far.
		async names() {
			const headers = await signIn();
			const names: string[] = [];
			let page: string | null | undefined =
				`${vault()}/secrets?${version}&maxresults=25`;
			while (page && names.length < AZURE_MAX_NAMES) {
				const response = await providerFetch(page, { headers });
				if (!response.ok) break;
				const body: { value?: { id: string }[]; nextLink?: string | null } =
					await response.json();
				for (const { id } of body.value ?? []) {
					// A secret's id is its URL; the name is the last segment.
					const name = id.split("/").pop();
					if (name) names.push(name);
				}
				page = body.nextLink;
			}
			return names.slice(0, AZURE_MAX_NAMES);
		},
	};
};

const SCALEWAY_PAGE = 100;
const SCALEWAY_MAX_NAMES = 500;

// References are `[folder/]name[:field]`. With a field, the secret holds
// JSON and the field is one of its keys.
export const parseScalewayRef = (ref: string) => {
	const [location, field] = atLastColon(ref) ?? [ref, null];
	const slash = location.lastIndexOf("/");
	const name = location.slice(slash + 1);
	if (!name) {
		throw new ConvexError(
			`Invalid Scaleway Secret Manager reference "${ref}": expected format <name> or <folder>/<name>[:field]`,
		);
	}
	const folder = slash < 0 ? "" : location.slice(0, slash);
	return { path: withoutTrailingSlashes(`/${folder}`) || "/", name, field };
};

const utf8FromBase64 = (encoded: string) =>
	new TextDecoder().decode(
		Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)),
	);

const scaleway = (config: VaultConfig): Vault => {
	const get = async (
		path: string,
		query: Record<string, string>,
		notFound?: string,
	) => {
		const response = await providerFetch(
			`${withoutTrailingSlashes(config.apiUrl)}/secret-manager/v1beta1/regions/${config.region}${path}?${new URLSearchParams(query)}`,
			{
				headers: {
					"X-Auth-Token": config.secretKey,
					Accept: "application/json",
				},
			},
		);
		if (response.ok) return response;
		if (response.status === 404 && notFound) {
			throw new ConvexError(`Scaleway Secret Manager: ${notFound}`);
		}
		const detail = await explained(
			response,
			(body) => body.message ?? body.error,
		);
		throw new ConvexError(
			`Scaleway Secret Manager: ${refusedOrFailed(response)} ${statusNote(response, detail)}`,
		);
	};

	const payloadOf = async (folder: string, name: string) => {
		const response = await get(
			"/secrets-by-path/versions/latest_enabled/access",
			{ project_id: config.projectId, secret_name: name, secret_path: folder },
			`secret "${name}" not found in path "${folder}"`,
		);
		const { data }: { data?: string } = await response.json();
		if (data === undefined) {
			throw new ConvexError(
				`Scaleway Secret Manager: secret "${name}" has no enabled version`,
			);
		}
		return utf8FromBase64(data);
	};

	const fieldOf = (payload: string, name: string, field: string) => {
		let content: Record<string, unknown>;
		try {
			content = JSON.parse(payload);
		} catch {
			throw new ConvexError(
				`Scaleway Secret Manager: secret "${name}" is not JSON, cannot extract field "${field}"`,
			);
		}
		const value = content[field];
		if (value === undefined || value === null) {
			throw new ConvexError(
				`Scaleway Secret Manager: field "${field}" not found in secret "${name}"`,
			);
		}
		return asText(value);
	};

	return {
		// Several references may share a secret, which is then fetched once.
		async read(refs) {
			const wanted = refs.map((ref) => ({ ref, ...parseScalewayRef(ref) }));
			const secretOf = (entry: { path: string; name: string }) =>
				`${entry.path}#${entry.name}`;
			const distinct = new Map(wanted.map((entry) => [secretOf(entry), entry]));
			const payloads = new Map<string, string>();
			await Promise.all(
				[...distinct].map(async ([secret, { path, name }]) => {
					payloads.set(secret, await payloadOf(path, name));
				}),
			);
			const values: Record<string, string> = {};
			for (const entry of wanted) {
				const payload = payloads.get(secretOf(entry)) as string;
				values[entry.ref] =
					entry.field === null
						? payload
						: fieldOf(payload, entry.name, entry.field);
			}
			return values;
		},

		// Only the status matters here; the answer is not read.
		async check() {
			await get("/secrets", { project_id: config.projectId, page_size: "1" });
		},

		async names() {
			const names: string[] = [];
			for (let page = 1; names.length < SCALEWAY_MAX_NAMES; page += 1) {
				const response = await get("/secrets", {
					project_id: config.projectId,
					page: String(page),
					page_size: String(SCALEWAY_PAGE),
				});
				const body: { secrets?: { name: string; path?: string }[] } =
					await response.json();
				const secrets = body.secrets ?? [];
				for (const { name, path } of secrets) {
					const folder = (path ?? "/").replace(/^\/+|\/+$/g, "");
					names.push(folder ? `${folder}/${name}` : name);
				}
				if (secrets.length < SCALEWAY_PAGE) break;
			}
			return names.slice(0, SCALEWAY_MAX_NAMES);
		},
	};
};

const phase = (config: VaultConfig): Vault => {
	// The console copies the token with its scheme in front, and people paste
	// either form. Whatever scheme came with it is dropped and one is added.
	const token = () =>
		config.token.trim().replace(/^(Bearer\s+)?(ServiceAccount\s+)?/i, "");

	const get = async (path: string, query: Record<string, string> = {}) => {
		const address = new URL(`${withoutTrailingSlashes(config.apiUrl)}${path}`);
		for (const [name, value] of Object.entries(query)) {
			address.searchParams.set(name, value);
		}
		const response = await providerFetch(address.toString(), {
			headers: {
				Authorization: `Bearer ServiceAccount ${token()}`,
				Accept: "application/json",
			},
		});
		if (response.ok) return response;
		const detail = await explained(
			response,
			(body) => body.error ?? body.message,
		);
		throw new ConvexError(
			`Phase: ${refusedOrFailed(response)} ${statusNote(response, detail)}`,
		);
	};

	const secrets = async () => {
		const response = await get("/v1/secrets/", {
			app_id: config.appId,
			env: config.env,
			path: config.path || "/",
		});
		const list: { key: string; value: string }[] | null = await response.json();
		const byKey: Record<string, string> = {};
		for (const { key, value } of list ?? []) byKey[key] = value;
		return byKey;
	};

	return {
		async read(refs) {
			return selected(
				await secrets(),
				refs,
				(ref) =>
					`Phase: secret "${ref}" not found in environment "${config.env}"`,
			);
		},

		// The REST API can read secrets only when the app keeps a server-side
		// copy of its keys, which is a setting of the app.
		async check() {
			const response = await get(`/v1/apps/${config.appId}/`);
			const app: { sseEnabled?: boolean } = await response.json();
			if (app.sseEnabled === false) {
				throw new ConvexError(
					"Phase: enable Server-side Encryption (SSE) on this Phase App to use the REST secrets API",
				);
			}
			await secrets();
		},

		async names() {
			return Object.keys(await secrets());
		},
	};
};

export const FETCH_VAULT_CLIENTS: Partial<
	Record<VaultProviderType, VaultClient>
> = {
	hashicorp: clientFor(hashicorp),
	infisical: clientFor(infisical),
	doppler: clientFor(doppler),
	azure: clientFor(azure),
	scaleway: clientFor(scaleway),
	phase: clientFor(phase),
};
