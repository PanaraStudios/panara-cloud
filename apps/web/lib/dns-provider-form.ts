import { z } from "zod";
import { sentSecret, shownSecret } from "./saved-secret.ts";

export const DNS_PROVIDERS = [
	{ value: "cloudflare", label: "Cloudflare" },
	{ value: "route53", label: "AWS Route53" },
	{ value: "porkbun", label: "Porkbun" },
	{ value: "infomaniak", label: "Infomaniak" },
	{ value: "ovh", label: "OVHcloud" },
] as const;

export type DnsProviderType = (typeof DNS_PROVIDERS)[number]["value"];

export const OVH_ENDPOINTS = [
	{ value: "ovh-eu", label: "OVHcloud Europe" },
	{ value: "ovh-ca", label: "OVHcloud Canada" },
	{ value: "ovh-us", label: "OVHcloud US" },
	{ value: "kimsufi-eu", label: "Kimsufi Europe" },
	{ value: "kimsufi-ca", label: "Kimsufi Canada" },
	{ value: "soyoustart-eu", label: "So you Start Europe" },
	{ value: "soyoustart-ca", label: "So you Start Canada" },
] as const;

export type DnsProviderFormValues = {
	name: string;
	providerType: DnsProviderType;
	apiToken: string;
	accessKeyId: string;
	secretAccessKey: string;
	apiKey: string;
	secretApiKey: string;
	endpoint: string;
	applicationKey: string;
	applicationSecret: string;
	consumerKey: string;
	zone: string;
};

export function dnsProviderDefaults(): DnsProviderFormValues {
	return {
		name: "",
		providerType: "cloudflare",
		apiToken: "",
		accessKeyId: "",
		secretAccessKey: "",
		apiKey: "",
		secretApiKey: "",
		endpoint: "ovh-eu",
		applicationKey: "",
		applicationSecret: "",
		consumerKey: "",
		zone: "",
	};
}

type CredentialKey = Exclude<
	keyof DnsProviderFormValues,
	"name" | "providerType"
>;

/** The credential fields each provider uses, and what an empty one asks
    for. Secret fields are stored encrypted and come back masked. */
export const DNS_FIELDS: Record<
	DnsProviderType,
	readonly { key: CredentialKey; secret?: boolean; missing?: string }[]
> = {
	cloudflare: [
		{ key: "apiToken", secret: true, missing: "Enter the API token" },
	],
	route53: [
		{ key: "accessKeyId", secret: true, missing: "Enter the access key ID" },
		{
			key: "secretAccessKey",
			secret: true,
			missing: "Enter the secret access key",
		},
	],
	porkbun: [
		{ key: "apiKey", secret: true, missing: "Enter the API key" },
		{ key: "secretApiKey", secret: true, missing: "Enter the secret API key" },
	],
	infomaniak: [
		{ key: "apiToken", secret: true, missing: "Enter the API token" },
	],
	ovh: [
		{ key: "endpoint" },
		{ key: "applicationKey", missing: "Enter the application key" },
		{
			key: "applicationSecret",
			secret: true,
			missing: "Enter the application secret",
		},
		{ key: "consumerKey", secret: true, missing: "Enter the consumer key" },
		{ key: "zone" },
	],
};

export function dnsProviderValues(stored: {
	name: string;
	providerType: DnsProviderType;
	config: Record<string, unknown>;
}): DnsProviderFormValues {
	const values = { ...dnsProviderDefaults(), name: stored.name };
	values.providerType = stored.providerType;
	for (const field of DNS_FIELDS[stored.providerType]) {
		const raw = stored.config[field.key];
		if (raw === undefined || raw === null) continue;
		const value = String(raw);
		values[field.key] = field.secret ? shownSecret(value) : value;
	}
	return values;
}

/** Editing, an empty secret keeps the saved one. */
export function dnsProviderSchema(creating: boolean) {
	return (
		z
			.object({
				name: z.string(),
				providerType: z.enum(
					DNS_PROVIDERS.map((provider) => provider.value) as [
						DnsProviderType,
						...DnsProviderType[],
					],
				),
				apiToken: z.string(),
				accessKeyId: z.string(),
				secretAccessKey: z.string(),
				apiKey: z.string(),
				secretApiKey: z.string(),
				endpoint: z.string(),
				applicationKey: z.string(),
				applicationSecret: z.string(),
				consumerKey: z.string(),
				zone: z.string(),
			})
			// One check for every field, so a credential's error shows even while
			// the name has one too.
			.superRefine((values, ctx) => {
				const nameError = !values.name
					? "Enter a name for the provider"
					: /^[a-zA-Z0-9_-]+$/.test(values.name)
						? null
						: "Use only letters, numbers, dashes and underscores";
				if (nameError) {
					ctx.addIssue({ code: "custom", path: ["name"], message: nameError });
				}
				for (const field of DNS_FIELDS[values.providerType]) {
					if (!field.missing || values[field.key].trim()) continue;
					if (field.secret && !creating) continue;
					ctx.addIssue({
						code: "custom",
						path: [field.key],
						message: field.missing,
					});
				}
			})
	);
}

/** The provider type and the flat string config create, update and test
    take: only the chosen provider's fields, secrets left empty while
    editing sent as the mask so the backend keeps them. */
export function dnsProviderConfig(
	values: DnsProviderFormValues,
	editing: boolean,
) {
	const config: Record<string, string> = {};
	for (const field of DNS_FIELDS[values.providerType]) {
		const value = values[field.key];
		if (field.key === "zone") {
			if (value.trim()) config.zone = value.trim();
			continue;
		}
		config[field.key] = field.secret ? sentSecret(value, editing) : value;
	}
	return { providerType: values.providerType, config };
}
