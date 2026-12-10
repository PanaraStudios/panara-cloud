import { z } from "zod";

/** The logs and metrics destination form. Credential fields come from the
    backend per provider type; `endpoint`, `apiKey` and `apiSecret` are stored
    encrypted and never sent back, so editing leaves them empty to keep them,
    and an optional one can be marked to clear on save. */

export type TelemetrySignal = "logs" | "metrics";

export const SIGNAL_OPTIONS = [
	{ value: "logs", label: "Logs", signals: ["logs"] },
	{ value: "metrics", label: "Metrics", signals: ["metrics"] },
	{
		value: "logs,metrics",
		label: "Logs and metrics",
		signals: ["logs", "metrics"],
	},
] as const satisfies readonly {
	value: string;
	label: string;
	signals: readonly TelemetrySignal[];
}[];

export const TOP_LEVEL_KEYS = new Set(["endpoint", "apiKey", "apiSecret"]);

export type CredentialField = {
	key: string;
	label: string;
	type?: string;
	required?: boolean;
	placeholder?: string;
	helpText?: string;
	signal?: TelemetrySignal;
};

export type TelemetryFormValues = {
	name: string;
	providerType: string;
	signals: string;
	enabled: boolean;
	fields: Record<string, string | undefined>;
	/** Optional stored credentials to clear on save. */
	cleared: Record<string, boolean>;
};

export function telemetryDefaults(): TelemetryFormValues {
	return {
		name: "",
		providerType: "",
		signals: "",
		enabled: true,
		fields: {},
		cleared: {},
	};
}

export function telemetryValues(stored: {
	name: string;
	providerType: string;
	signals: readonly string[];
	enabled: boolean;
	extraConfig?: unknown;
}): TelemetryFormValues {
	return {
		name: stored.name,
		providerType: stored.providerType,
		signals: stored.signals.join(","),
		enabled: stored.enabled,
		fields: { ...((stored.extraConfig ?? {}) as Record<string, string>) },
		cleared: {},
	};
}

export const telemetrySchema = z.object({
	name: z.string().min(1, "Enter a name for the destination"),
	providerType: z.string().min(1, "Choose a provider"),
	signals: z.string().min(1, "Choose what it sends"),
	enabled: z.boolean(),
	fields: z.record(z.string(), z.string().optional()),
	cleared: z.record(z.string(), z.boolean()),
});

export const toSignals = (value: string): TelemetrySignal[] => [
	...(SIGNAL_OPTIONS.find((option) => option.value === value)?.signals ?? []),
];

/** The backend's labels are in title case ("Source Token"); the form shows
    them in sentence case, keeping acronyms ("Access key ID"). */
export function sentenceLabel(label: string) {
	return label
		.split(" ")
		.map((word, index) =>
			index === 0 || (word.length > 1 && word === word.toUpperCase())
				? word
				: word.toLowerCase(),
		)
		.join(" ");
}

export function visibleFields(
	fields: readonly CredentialField[],
	signals: readonly TelemetrySignal[],
) {
	return fields.filter(
		(field) => !field.signal || signals.includes(field.signal),
	);
}

/** Required fields depend on the type and what it sends, so they are
    checked here rather than in the schema. A stored credential counts as
    filled while editing, unless it is being cleared. */
export function missingFields(
	values: TelemetryFormValues,
	visible: readonly CredentialField[],
	editing: boolean,
) {
	return visible
		.filter((field) => {
			const keepsStored =
				editing && TOP_LEVEL_KEYS.has(field.key) && !values.cleared[field.key];
			return field.required && !values.fields[field.key] && !keepsStored;
		})
		.map((field) => ({
			key: field.key,
			message: `Enter the ${sentenceLabel(field.label).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`,
		}));
}

export type TelemetryPayload = {
	name: string;
	providerType: string;
	signals: TelemetrySignal[];
	enabled: boolean;
	endpoint?: string | null;
	apiKey?: string | null;
	apiSecret?: string | null;
	extraConfig?: Record<string, string>;
};

/** What create and update send: a typed credential, `null` to clear one,
    nothing to keep it; the other fields together as `extraConfig`. */
export function telemetryPayload(
	values: TelemetryFormValues,
	visible: readonly CredentialField[],
): TelemetryPayload {
	const payload: TelemetryPayload = {
		name: values.name,
		providerType: values.providerType,
		signals: toSignals(values.signals),
		enabled: values.enabled,
	};
	const extraConfig: Record<string, string> = {};
	let hasExtraConfig = false;
	for (const field of visible) {
		const value = values.fields[field.key] ?? "";
		if (
			field.key === "endpoint" ||
			field.key === "apiKey" ||
			field.key === "apiSecret"
		) {
			if (value) payload[field.key] = value;
			else if (values.cleared[field.key]) payload[field.key] = null;
		} else {
			hasExtraConfig = true;
			extraConfig[field.key] = value;
		}
	}
	if (hasExtraConfig) payload.extraConfig = extraConfig;
	return payload;
}

/** Whether the credentials were changed, and whether only some of the
    stored ones were: a test then can't mix typed and stored values. */
export function credentialChanges(
	values: TelemetryFormValues,
	visible: readonly CredentialField[],
	initialFields: Record<string, string | undefined>,
	editing: boolean,
) {
	const topLevel = visible
		.filter((field) => TOP_LEVEL_KEYS.has(field.key))
		.map((field) => field.key);
	const touchedTopLevel = topLevel.filter(
		(key) => !!values.fields[key] || values.cleared[key],
	);
	const touchedExtra = visible
		.filter((field) => !TOP_LEVEL_KEYS.has(field.key))
		.filter(
			(field) =>
				(values.fields[field.key] ?? "") !== (initialFields[field.key] ?? ""),
		);
	const any = touchedTopLevel.length > 0 || touchedExtra.length > 0;
	return {
		any,
		partial: editing && any && touchedTopLevel.length < topLevel.length,
	};
}

export const agentsUsingProvider = (
	targets: Array<{ name: string; telemetryProviderIds: string[] }> | undefined,
	telemetryProviderId: string,
) =>
	(targets ?? [])
		.filter((target) =>
			target.telemetryProviderIds.includes(telemetryProviderId),
		)
		.map((target) => target.name)
		.join(", ");
