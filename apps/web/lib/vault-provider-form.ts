import { z } from "zod";
import { sentSecret, shownSecret } from "./saved-secret.ts";

export const VAULT_PROVIDERS = [
	{ value: "hashicorp", label: "HashiCorp Vault / OpenBao" },
	{ value: "infisical", label: "Infisical" },
	{ value: "aws", label: "AWS Secrets Manager" },
	{ value: "aws-parameter-store", label: "AWS Parameter Store" },
	{ value: "doppler", label: "Doppler" },
	{ value: "azure", label: "Azure Key Vault" },
	{ value: "scaleway", label: "Scaleway Secret Manager" },
	{ value: "phase", label: "Phase" },
] as const;

export type VaultProviderType = (typeof VAULT_PROVIDERS)[number]["value"];

export const SCALEWAY_REGIONS = [
	{ value: "fr-par", label: "fr-par" },
	{ value: "nl-ams", label: "nl-ams" },
	{ value: "pl-waw", label: "pl-waw" },
] as const;

export type VaultAssignment = { projectId: string; environmentIds: string[] };

export type VaultProviderFormValues = {
	name: string;
	providerType: VaultProviderType;
	url: string;
	token: string;
	namespace: string;
	mount: string;
	siteUrl: string;
	clientId: string;
	clientSecret: string;
	projectId: string;
	environmentSlug: string;
	secretPath: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
	parameterPath: string;
	serviceToken: string;
	awsEndpoint: string;
	vaultUri: string;
	tenantId: string;
	azureClientId: string;
	azureClientSecret: string;
	dopplerProject: string;
	dopplerConfig: string;
	scalewayRegion: string;
	scalewayProjectId: string;
	scalewaySecretKey: string;
	scalewayApiUrl: string;
	phaseToken: string;
	phaseAppId: string;
	phaseEnv: string;
	phasePath: string;
	phaseApiUrl: string;
	assignments: VaultAssignment[];
};

export function vaultProviderDefaults(): VaultProviderFormValues {
	return {
		name: "",
		providerType: "hashicorp",
		url: "",
		token: "",
		namespace: "",
		mount: "secret",
		siteUrl: "https://app.infisical.com",
		clientId: "",
		clientSecret: "",
		projectId: "",
		environmentSlug: "",
		secretPath: "/",
		region: "",
		accessKeyId: "",
		secretAccessKey: "",
		parameterPath: "",
		serviceToken: "",
		awsEndpoint: "",
		vaultUri: "",
		tenantId: "",
		azureClientId: "",
		azureClientSecret: "",
		dopplerProject: "",
		dopplerConfig: "",
		scalewayRegion: "fr-par",
		scalewayProjectId: "",
		scalewaySecretKey: "",
		scalewayApiUrl: "https://api.scaleway.com",
		phaseToken: "",
		phaseAppId: "",
		phaseEnv: "",
		phasePath: "/",
		phaseApiUrl: "https://api.phase.dev",
		assignments: [],
	};
}

type CredentialKey = Exclude<
	keyof VaultProviderFormValues,
	"name" | "providerType" | "assignments"
>;

type VaultField = {
	key: CredentialKey;
	/** Its name in the stored config, where it differs. */
	config?: string;
	/** Stored encrypted; it comes back masked. */
	secret?: boolean;
	/** What an empty field asks for; no message, no check. */
	missing?: string;
	/** Checked as a URL when it has a value; the example in the message. */
	url?: string;
	/** Sent when the field is empty. */
	fallback?: string;
	/** Sent only when it has a value. */
	omitEmpty?: boolean;
	trim?: boolean;
};

/** The fields each provider uses, in the order its config is sent. */
export const VAULT_FIELDS: Record<VaultProviderType, readonly VaultField[]> = {
	hashicorp: [
		{
			key: "url",
			missing: "Enter the Vault URL",
			url: "https://vault.example.com:8200",
		},
		{ key: "token", secret: true, missing: "Enter the token" },
		{ key: "namespace", omitEmpty: true },
		{ key: "mount", missing: "Enter the KV mount", fallback: "secret" },
	],
	infisical: [
		{
			key: "siteUrl",
			missing: "Enter the site URL",
			url: "https://app.infisical.com",
			fallback: "https://app.infisical.com",
		},
		{ key: "clientId", missing: "Enter the client ID" },
		{ key: "clientSecret", secret: true, missing: "Enter the client secret" },
		{ key: "projectId", missing: "Enter the project ID" },
		{ key: "environmentSlug", missing: "Enter the environment" },
		{ key: "secretPath", fallback: "/" },
	],
	aws: [
		{ key: "region", missing: "Enter the region" },
		{ key: "accessKeyId", missing: "Enter the access key ID" },
		{
			key: "secretAccessKey",
			secret: true,
			missing: "Enter the secret access key",
		},
		{ key: "awsEndpoint", config: "endpoint", url: "", omitEmpty: true },
	],
	"aws-parameter-store": [
		{ key: "region", missing: "Enter the region" },
		{ key: "accessKeyId", missing: "Enter the access key ID" },
		{
			key: "secretAccessKey",
			secret: true,
			missing: "Enter the secret access key",
		},
		{ key: "awsEndpoint", config: "endpoint", url: "", omitEmpty: true },
		{ key: "parameterPath", omitEmpty: true, trim: true },
	],
	doppler: [
		{ key: "serviceToken", secret: true, missing: "Enter the token" },
		{ key: "dopplerProject", config: "project", omitEmpty: true },
		{ key: "dopplerConfig", config: "config", omitEmpty: true },
	],
	azure: [
		{
			key: "vaultUri",
			missing: "Enter the vault URI",
			url: "https://my-vault.vault.azure.net",
		},
		{ key: "tenantId", missing: "Enter the tenant ID" },
		{
			key: "azureClientId",
			config: "clientId",
			missing: "Enter the client ID",
		},
		{
			key: "azureClientSecret",
			config: "clientSecret",
			secret: true,
			missing: "Enter the client secret",
		},
	],
	scaleway: [
		{
			key: "scalewayRegion",
			config: "region",
			missing: "Choose a region",
			fallback: "fr-par",
		},
		{
			key: "scalewayProjectId",
			config: "projectId",
			missing: "Enter the project ID",
		},
		{
			key: "scalewaySecretKey",
			config: "secretKey",
			secret: true,
			missing: "Enter the secret key",
		},
		{
			key: "scalewayApiUrl",
			config: "apiUrl",
			url: "https://api.scaleway.com",
			fallback: "https://api.scaleway.com",
		},
	],
	phase: [
		{
			key: "phaseToken",
			config: "token",
			secret: true,
			missing: "Enter the service account token",
		},
		{ key: "phaseAppId", config: "appId", missing: "Enter the app ID" },
		{ key: "phaseEnv", config: "env", missing: "Enter the environment" },
		{ key: "phasePath", config: "path", fallback: "/" },
		{
			key: "phaseApiUrl",
			config: "apiUrl",
			url: "https://api.phase.dev",
			fallback: "https://api.phase.dev",
		},
	],
};

/** The keys of the chosen provider's fields, for checking just them. */
export const vaultFieldKeys = (type: VaultProviderType) =>
	VAULT_FIELDS[type].map((field) => field.key);

/** A stored provider as form values; masked secrets show empty. */
export function vaultProviderValues(stored: {
	name: string;
	providerType: VaultProviderType;
	config: Record<string, string | number | boolean>;
	assignments?: readonly VaultAssignment[];
}): VaultProviderFormValues {
	const values = {
		...vaultProviderDefaults(),
		name: stored.name,
		providerType: stored.providerType,
		assignments: (stored.assignments ?? []).map((assignment) => ({
			projectId: assignment.projectId,
			environmentIds: [...assignment.environmentIds],
		})),
	};
	for (const field of VAULT_FIELDS[stored.providerType]) {
		const raw = stored.config[field.config ?? field.key];
		const value = raw === undefined ? "" : String(raw);
		values[field.key] = field.secret ? shownSecret(value) : value;
	}
	return values;
}

const isUrl = (value: string) => {
	try {
		new URL(value);
		return true;
	} catch {
		return false;
	}
};

const NAME = /^[a-zA-Z0-9_-]+$/;

/** Whether a connection setting (any field that isn't a secret) differs
    from the saved vault. The backend then keeps no saved secret, so a
    stored token is never sent to a new endpoint: each one is typed again. */
export function connectionChanged(
	values: VaultProviderFormValues,
	stored: VaultProviderFormValues | null,
) {
	if (!stored) return false;
	const sent = (from: VaultProviderFormValues) =>
		vaultProviderConfig(from, true).config;
	const now = sent(values);
	const before = sent(stored);
	return VAULT_FIELDS[values.providerType].some((field) => {
		if (field.secret) return false;
		const key = field.config ?? field.key;
		return (now[key] ?? "").trim() !== (before[key] ?? "").trim();
	});
}

/** Editing, an empty secret keeps the saved one, unless a connection
    setting changed (`saved` gives the vault as stored). */
export function vaultProviderSchema(
	creating: boolean,
	saved: () => VaultProviderFormValues | null = () => null,
) {
	const text = z.string();
	return z
		.object({
			name: text,
			providerType: z.enum(
				VAULT_PROVIDERS.map((provider) => provider.value) as [
					VaultProviderType,
					...VaultProviderType[],
				],
			),
			url: text,
			token: text,
			namespace: text,
			mount: text,
			siteUrl: text,
			clientId: text,
			clientSecret: text,
			projectId: text,
			environmentSlug: text,
			secretPath: text,
			region: text,
			accessKeyId: text,
			secretAccessKey: text,
			parameterPath: text,
			serviceToken: text,
			awsEndpoint: text,
			vaultUri: text,
			tenantId: text,
			azureClientId: text,
			azureClientSecret: text,
			dopplerProject: text,
			dopplerConfig: text,
			scalewayRegion: text,
			scalewayProjectId: text,
			scalewaySecretKey: text,
			scalewayApiUrl: text,
			phaseToken: text,
			phaseAppId: text,
			phaseEnv: text,
			phasePath: text,
			phaseApiUrl: text,
			assignments: z.array(
				z.object({ projectId: text, environmentIds: z.array(text) }),
			),
		})
		.superRefine((values, ctx) => {
			const issue = (path: string, message: string) =>
				ctx.addIssue({ code: "custom", path: [path], message });
			const retype = !creating && connectionChanged(values, saved());
			if (!values.name) issue("name", "Enter a name for the vault");
			else if (!NAME.test(values.name))
				issue("name", "Use only letters, numbers, dashes and underscores");
			for (const field of VAULT_FIELDS[values.providerType]) {
				const value = values[field.key];
				if (!value) {
					if (field.secret && retype)
						issue(field.key, "Enter it again; the connection settings changed");
					else if (field.missing && !(field.secret && !creating))
						issue(field.key, field.missing);
					continue;
				}
				if (field.url !== undefined && !isUrl(value)) {
					issue(
						field.key,
						field.url
							? `Enter a URL, such as ${field.url}`
							: "Enter a full URL, like https://example.com",
					);
				}
			}
			if (
				values.providerType === "aws-parameter-store" &&
				values.parameterPath &&
				!values.parameterPath.trim().startsWith("/")
			) {
				issue("parameterPath", "Start the path with /");
			}
			// Personal and CLI tokens don't carry a project and config.
			if (
				values.providerType === "doppler" &&
				values.serviceToken &&
				!values.serviceToken.startsWith("dp.st.")
			) {
				if (!values.dopplerProject)
					issue(
						"dopplerProject",
						"Enter the project; personal and CLI tokens need it",
					);
				if (!values.dopplerConfig)
					issue(
						"dopplerConfig",
						"Enter the config; personal and CLI tokens need it",
					);
			}
		});
}

/** The provider type and the flat config create, update and test take:
    only the chosen provider's fields, secrets left empty while editing sent
    as the mask so the backend keeps them. */
export function vaultProviderConfig(
	values: VaultProviderFormValues,
	editing: boolean,
) {
	const config: Record<string, string> = {};
	for (const field of VAULT_FIELDS[values.providerType]) {
		const raw = field.trim ? values[field.key].trim() : values[field.key];
		const key = field.config ?? field.key;
		if (field.secret) {
			config[key] = sentSecret(raw, editing);
		} else if (raw) {
			config[key] = raw;
		} else if (field.fallback !== undefined) {
			config[key] = field.fallback;
		} else if (!field.omitEmpty) {
			config[key] = raw;
		}
	}
	return { providerType: values.providerType, config };
}

/** Which projects, and which of their environments, may use the vault. */
export function vaultAssignments(values: VaultProviderFormValues) {
	return values.assignments.map((assignment) => ({
		projectId: assignment.projectId,
		environmentIds: [...assignment.environmentIds],
	}));
}

/** The vault list's "Projects that can use it" cell. A member is sent only
    the assignments to projects given to them, so what they read is counted
    as theirs and never as the whole list. */
export function assignedProjectsLabel(count: number, seesAll: boolean) {
	if (!seesAll) {
		return count === 0 ? "None of your projects" : `${count} of your projects`;
	}
	if (count === 0) return "Not assigned yet";
	return `${count} ${count === 1 ? "project" : "projects"}`;
}

/** Choosing a project or taking it away; a project taken away forgets the
    environments chosen in it. */
export function toggleProject(
	assignments: readonly VaultAssignment[],
	projectId: string,
): VaultAssignment[] {
	return assignments.some((a) => a.projectId === projectId)
		? assignments.filter((a) => a.projectId !== projectId)
		: [...assignments, { projectId, environmentIds: [] }];
}

export function toggleEnvironment(
	assignments: readonly VaultAssignment[],
	projectId: string,
	environmentId: string,
): VaultAssignment[] {
	return assignments.map((a) => {
		if (a.projectId !== projectId) return a;
		const has = a.environmentIds.includes(environmentId);
		return {
			...a,
			environmentIds: has
				? a.environmentIds.filter((e) => e !== environmentId)
				: [...a.environmentIds, environmentId],
		};
	});
}
