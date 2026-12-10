import {
	logDriverError,
	logDriverTrustError,
	normalizeSwarmHealthCheck,
	type SwarmHealthCheck,
} from "@panara-cloud/backend/dockerSwarm";
import { z } from "zod";

/* The rules of a service's Swarm settings page: what each of its eleven
   sections shows from the stored setting, what it checks, and what it sends
   to `updateServiceSettings`. Every section saves on its own; an empty
   section is sent as null, which clears the setting so Docker's default
   applies. Durations are stored in nanoseconds and typed in seconds. */

// ─── Durations and numbers ────────────────────────────────────────────────

const NANOS_PER_SECOND = 1_000_000_000;

/** A stored duration in nanoseconds as the seconds the field shows. */
export const secondsText = (nanos: number | null | undefined): string =>
	nanos === null || nanos === undefined ? "" : String(nanos / NANOS_PER_SECOND);

/** Seconds as typed, in nanoseconds; empty is unset. */
export const nanosFromSeconds = (text: string): number | undefined => {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	return Math.round(Number(trimmed) * NANOS_PER_SECOND);
};

const numberText = (value: number | null | undefined): string =>
	value === null || value === undefined ? "" : String(value);

const numberOrUndefined = (text: string): number | undefined => {
	const trimmed = text.trim();
	return trimmed === "" ? undefined : Number(trimmed);
};

const isSeconds = (text: string) => {
	const trimmed = text.trim();
	if (trimmed === "") return true;
	const value = Number(trimmed);
	return Number.isFinite(value) && value >= 0;
};

const isWhole = (text: string) => {
	const trimmed = text.trim();
	return trimmed === "" || /^\d+$/.test(trimmed);
};

const seconds = z
	.string()
	.refine(isSeconds, "Enter a number of seconds, such as 10");

const whole = z.string().refine(isWhole, "Use a whole number, such as 3");

const filled = (text: string) => text.trim() !== "";

// ─── The sections ─────────────────────────────────────────────────────────

export const SWARM_SECTIONS = [
	{
		id: "health-check",
		key: "healthCheckSwarm",
		title: "Health check",
		description: "How Docker tests that a container is healthy.",
		unset: "Not set: the image's own health check runs, if it has one.",
	},
	{
		id: "restart-policy",
		key: "restartPolicySwarm",
		title: "Restart policy",
		description: "When and how often Docker restarts a container that stops.",
		unset: "Not set: Docker restarts a container whenever it stops.",
	},
	{
		id: "placement",
		key: "placementSwarm",
		title: "Placement",
		description: "Which nodes of the cluster the service's tasks can run on.",
		unset:
			"Not set: a service with volumes stays on the manager node, any other runs on any node.",
	},
	{
		id: "update-config",
		key: "updateConfigSwarm",
		title: "Update config",
		description: "How a deploy replaces the running tasks.",
		unset:
			"Not set: one task at a time, the new one started first, rolled back if it fails.",
	},
	{
		id: "rollback-config",
		key: "rollbackConfigSwarm",
		title: "Rollback config",
		description: "How Docker rolls back an update that failed.",
		unset: "Not set: one task at a time, the previous one started first.",
	},
	{
		id: "mode",
		key: "modeSwarm",
		title: "Mode",
		description:
			"Replicated runs the replicas you ask for; global runs one task on every node.",
		unset:
			"Not set: replicated, with the number of replicas set under Replicas.",
	},
	{
		id: "network",
		key: "networkSwarm",
		title: "Network",
		description: "Networks the service joins, with aliases and driver options.",
		unset: "Not set: the service joins Panara Cloud's own network.",
	},
	{
		id: "labels",
		key: "labelsSwarm",
		title: "Labels",
		description: "Key and value pairs on the service, to organize and filter.",
		unset: "Not set: the service carries only the labels Panara Cloud adds.",
	},
	{
		id: "stop-grace-period",
		key: "stopGracePeriodSwarm",
		title: "Stop grace period",
		description:
			"How long Docker waits for a container to stop before it kills it.",
		unset: "Not set: Docker waits 10 seconds before it kills a container.",
	},
	{
		id: "endpoint-spec",
		key: "endpointSpecSwarm",
		title: "Endpoint spec",
		description:
			"How other services reach this one: one virtual IP, or DNS round robin.",
		unset: "Not set: the service gets one virtual IP.",
	},
	{
		id: "log-driver",
		key: "logDriverSwarm",
		title: "Log driver",
		description:
			"Where the containers' logs go, with options such as max-size and max-file.",
		unset: "Not set: the Docker daemon's log driver applies.",
	},
] as const;

export type SwarmSectionId = (typeof SWARM_SECTIONS)[number]["id"];
type SwarmKey = (typeof SWARM_SECTIONS)[number]["key"];

export const swarmSection = (id: SwarmSectionId) =>
	SWARM_SECTIONS.find((section) => section.id === id) ??
	(SWARM_SECTIONS[0] as (typeof SWARM_SECTIONS)[number]);

/** Whether a stored setting holds anything: an empty list or a log driver
    without a name is the same as none. */
export function isSwarmSettingSet(value: unknown): boolean {
	if (value === null || value === undefined) return false;
	if (Array.isArray(value)) return value.length > 0;
	if (typeof value === "object" && ("Mode" in value || "Ports" in value)) {
		const spec = value as StoredEndpointSpec;
		return Boolean(spec.Mode) || (spec.Ports?.length ?? 0) > 0;
	}
	if (typeof value === "object" && "Name" in value)
		return Boolean((value as { Name?: string }).Name?.trim());
	return true;
}

/** How many of the eleven sections hold a setting of their own. */
export function customizedSwarmSections(
	stored: Partial<Record<SwarmKey, unknown>> | null | undefined,
): number {
	if (!stored) return 0;
	return SWARM_SECTIONS.filter((section) =>
		isSwarmSettingSet(stored[section.key]),
	).length;
}

// ─── Health check ─────────────────────────────────────────────────────────

export const healthCheckSchema = z.object({
	test: z.array(z.object({ value: z.string() })),
	interval: seconds,
	timeout: seconds,
	startPeriod: seconds,
	retries: whole,
});

export type HealthCheckValues = z.infer<typeof healthCheckSchema>;

export const healthCheckValues = (
	stored: SwarmHealthCheck | null | undefined,
): HealthCheckValues => ({
	test: (stored?.Test ?? []).map((value) => ({ value })),
	interval: secondsText(stored?.Interval),
	timeout: secondsText(stored?.Timeout),
	startPeriod: secondsText(stored?.StartPeriod),
	retries: numberText(stored?.Retries),
});

/** The check as the form holds it, before it is normalized. */
export const healthCheckDraft = (
	values: HealthCheckValues,
): SwarmHealthCheck => ({
	Test: values.test.map((row) => row.value),
	Interval: nanosFromSeconds(values.interval),
	Timeout: nanosFromSeconds(values.timeout),
	StartPeriod: nanosFromSeconds(values.startPeriod),
	Retries: numberOrUndefined(values.retries),
});

/** What is sent: the normalized check, or null when nothing is set. Throws
    with the reason when the test can't be read. */
export const healthCheckInput = (values: HealthCheckValues) =>
	normalizeSwarmHealthCheck(healthCheckDraft(values)) ?? null;

// ─── Restart policy ───────────────────────────────────────────────────────

export const RESTART_CONDITIONS = [
	{ value: "none", label: "None" },
	{ value: "on-failure", label: "On failure" },
	{ value: "any", label: "Any" },
] as const;

export const restartPolicySchema = z.object({
	condition: z.string(),
	delay: seconds,
	maxAttempts: whole,
	window: seconds,
});

export type RestartPolicyValues = z.infer<typeof restartPolicySchema>;

type StoredRestartPolicy = {
	Condition?: string;
	Delay?: number;
	MaxAttempts?: number;
	Window?: number;
};

export const restartPolicyValues = (
	stored: StoredRestartPolicy | null | undefined,
): RestartPolicyValues => ({
	condition: stored?.Condition ?? "",
	delay: secondsText(stored?.Delay),
	maxAttempts: numberText(stored?.MaxAttempts),
	window: secondsText(stored?.Window),
});

const anyValue = (record: Record<string, unknown>) =>
	Object.values(record).some(
		(value) => value !== undefined && value !== null && value !== "",
	);

export const restartPolicyInput = (
	values: RestartPolicyValues,
): StoredRestartPolicy | null => {
	const policy = {
		Condition: values.condition || undefined,
		Delay: nanosFromSeconds(values.delay),
		MaxAttempts: numberOrUndefined(values.maxAttempts),
		Window: nanosFromSeconds(values.window),
	};
	return anyValue(policy) ? policy : null;
};

// ─── Placement ────────────────────────────────────────────────────────────

export const placementSchema = z.object({
	constraints: z.array(
		z.object({
			value: z.string().refine(filled, "Enter the constraint, or remove it"),
		}),
	),
	preferences: z.array(
		z.object({
			value: z
				.string()
				.refine(filled, "Enter the label to spread on, or remove it"),
		}),
	),
	maxReplicas: whole,
	platforms: z.array(
		z.object({
			architecture: z
				.string()
				.refine(filled, "Enter the architecture, such as amd64"),
			os: z.string().refine(filled, "Enter the OS, such as linux"),
		}),
	),
});

export type PlacementValues = z.infer<typeof placementSchema>;

type StoredPlacement = {
	Constraints?: string[];
	Preferences?: { Spread: { SpreadDescriptor: string } }[];
	MaxReplicas?: number;
	Platforms?: { Architecture: string; OS: string }[];
};

export const placementValues = (
	stored: StoredPlacement | null | undefined,
): PlacementValues => ({
	constraints: (stored?.Constraints ?? []).map((value) => ({ value })),
	preferences: (stored?.Preferences ?? []).map((preference) => ({
		value: preference.Spread?.SpreadDescriptor ?? "",
	})),
	maxReplicas: numberText(stored?.MaxReplicas),
	platforms: (stored?.Platforms ?? []).map((platform) => ({
		architecture: platform.Architecture,
		os: platform.OS,
	})),
});

export const placementInput = (
	values: PlacementValues,
): StoredPlacement | null => {
	const maxReplicas = numberOrUndefined(values.maxReplicas);
	const hasAnyValue =
		values.constraints.length > 0 ||
		values.preferences.length > 0 ||
		values.platforms.length > 0 ||
		maxReplicas !== undefined;
	if (!hasAnyValue) return null;
	return {
		Constraints: values.constraints.map((row) => row.value),
		Preferences: values.preferences.map((row) => ({
			Spread: { SpreadDescriptor: row.value },
		})),
		MaxReplicas: maxReplicas,
		Platforms: values.platforms.map((row) => ({
			Architecture: row.architecture,
			OS: row.os,
		})),
	};
};

// ─── Update and rollback config ───────────────────────────────────────────

export const UPDATE_FAILURE_ACTIONS = [
	{ value: "pause", label: "Pause" },
	{ value: "continue", label: "Continue" },
	{ value: "rollback", label: "Rollback" },
] as const;

/** A rollback that fails can't roll back. */
export const ROLLBACK_FAILURE_ACTIONS = UPDATE_FAILURE_ACTIONS.filter(
	(action) => action.value !== "rollback",
);

export const UPDATE_ORDERS = [
	{ value: "stop-first", label: "Stop first" },
	{ value: "start-first", label: "Start first" },
] as const;

const isRatio = (text: string) => {
	const trimmed = text.trim();
	if (trimmed === "") return true;
	const value = Number(trimmed);
	return Number.isFinite(value) && value >= 0 && value <= 1;
};

/** Parallelism and order are required by Docker once anything is set; an
    empty section is no setting at all. */
export const updateConfigSchema = z
	.object({
		parallelism: whole,
		delay: seconds,
		failureAction: z.string(),
		monitor: seconds,
		maxFailureRatio: z
			.string()
			.refine(isRatio, "Use a number from 0 to 1, such as 0.1"),
		order: z.string(),
	})
	.superRefine((values, ctx) => {
		if (!anyValue(values)) return;
		if (!filled(values.parallelism)) {
			ctx.addIssue({
				code: "custom",
				path: ["parallelism"],
				message: "Enter how many tasks change at once, such as 1",
			});
		}
		if (!values.order) {
			ctx.addIssue({
				code: "custom",
				path: ["order"],
				message: "Choose an order",
			});
		}
	});

export type UpdateConfigValues = z.infer<typeof updateConfigSchema>;

type StoredUpdateConfig = {
	Parallelism: number;
	Delay?: number;
	FailureAction?: string;
	Monitor?: number;
	MaxFailureRatio?: number;
	Order: string;
};

export const updateConfigValues = (
	stored: Partial<StoredUpdateConfig> | null | undefined,
): UpdateConfigValues => ({
	parallelism: numberText(stored?.Parallelism),
	delay: secondsText(stored?.Delay),
	failureAction: stored?.FailureAction ?? "",
	monitor: secondsText(stored?.Monitor),
	maxFailureRatio: numberText(stored?.MaxFailureRatio),
	order: stored?.Order ?? "",
});

export const updateConfigInput = (
	values: UpdateConfigValues,
): StoredUpdateConfig | null => {
	if (!anyValue(values)) return null;
	return {
		Parallelism: Number(values.parallelism.trim()),
		Delay: nanosFromSeconds(values.delay),
		FailureAction: values.failureAction || undefined,
		Monitor: nanosFromSeconds(values.monitor),
		MaxFailureRatio: numberOrUndefined(values.maxFailureRatio),
		Order: values.order,
	};
};

// ─── Mode ─────────────────────────────────────────────────────────────────

export const MODE_TYPES = [
	{ value: "Replicated", label: "Replicated" },
	{ value: "Global", label: "Global" },
] as const;

export const modeSchema = z.object({
	type: z.enum(["", "Replicated", "Global"]),
	replicas: whole,
});

export type ModeValues = z.infer<typeof modeSchema>;

type StoredMode = {
	Replicated?: { Replicas?: number };
	Global?: Record<string, never>;
};

/** A job mode (only from an import) shows as not chosen, as it always did. */
export const modeValues = (
	stored: StoredMode | null | undefined,
): ModeValues => {
	if (stored?.Replicated)
		return {
			type: "Replicated",
			replicas: numberText(stored.Replicated.Replicas),
		};
	if (stored?.Global) return { type: "Global", replicas: "" };
	return { type: "", replicas: "" };
};

export const modeInput = (values: ModeValues): StoredMode | null => {
	if (!values.type) return null;
	if (values.type === "Global") return { Global: {} };
	return { Replicated: { Replicas: numberOrUndefined(values.replicas) } };
};

// ─── Network ──────────────────────────────────────────────────────────────

const keyValueRow = z.object({ key: z.string(), value: z.string() });

export const networkSchema = z.object({
	networks: z.array(
		z.object({
			target: z
				.string()
				.refine(filled, "Enter the network's name, or remove the network"),
			aliases: z.string(),
			driverOpts: z.array(keyValueRow),
		}),
	),
});

export type NetworkValues = z.infer<typeof networkSchema>;

type StoredNetwork = {
	Target?: string;
	Aliases?: string[];
	DriverOpts?: { key: string; value: string }[];
};

export const networkValues = (
	stored: StoredNetwork[] | null | undefined,
): NetworkValues => ({
	networks: (stored ?? []).map((network) => ({
		target: network.Target || "",
		aliases: network.Aliases?.join(", ") || "",
		driverOpts: (network.DriverOpts ?? []).map(({ key, value }) => ({
			key,
			value: value ?? "",
		})),
	})),
});

/** Aliases are split on commas; a driver option without a key is left out. */
export const networkInput = (values: NetworkValues): StoredNetwork[] | null => {
	const networks = values.networks
		.filter((network) => network.target)
		.map((network) => {
			const options = network.driverOpts.filter(
				(option) => option.key.trim() !== "",
			);
			return {
				Target: network.target,
				Aliases: network.aliases
					? network.aliases.split(",").map((alias) => alias.trim())
					: undefined,
				DriverOpts:
					options.length > 0
						? options.map((option) => ({
								key: option.key.trim(),
								value: option.value,
							}))
						: undefined,
			};
		});
	return networks.length > 0 ? networks : null;
};

// ─── Labels ───────────────────────────────────────────────────────────────

export const labelsSchema = z.object({
	labels: z.array(
		z.object({
			key: z.string().refine(filled, "Enter the key, or remove the label"),
			value: z.string().refine(filled, "Enter the value, or remove the label"),
		}),
	),
});

export type LabelsValues = z.infer<typeof labelsSchema>;

type KeyValue = { key: string; value: string };

export const labelsValues = (
	stored: KeyValue[] | null | undefined,
): LabelsValues => ({
	labels: (stored ?? []).map(({ key, value }) => ({ key, value })),
});

export const labelsInput = (values: LabelsValues): KeyValue[] | null => {
	const labels = values.labels.filter(({ key, value }) => key && value);
	return labels.length > 0 ? labels : null;
};

// ─── Stop grace period ────────────────────────────────────────────────────

export const stopGracePeriodSchema = z.object({ seconds });

export type StopGracePeriodValues = z.infer<typeof stopGracePeriodSchema>;

export const stopGracePeriodValues = (
	stored: number | string | null | undefined,
): StopGracePeriodValues => ({
	seconds:
		stored === null || stored === undefined ? "" : secondsText(Number(stored)),
});

export const stopGracePeriodInput = (
	values: StopGracePeriodValues,
): number | null => nanosFromSeconds(values.seconds) ?? null;

// ─── Endpoint spec ────────────────────────────────────────────────────────

export const ENDPOINT_MODES = [
	{ value: "vip", label: "VIP (virtual IP)" },
	{ value: "dnsrr", label: "DNS round robin" },
] as const;

export const endpointSpecSchema = z.object({ mode: z.string() });

export type EndpointSpecValues = z.infer<typeof endpointSpecSchema>;

/** What the service stores. Published ports only come from an import:
    this page sets the mode and never edits them. */
export type StoredEndpointSpec = {
	Mode?: string;
	Ports?: {
		Protocol?: string;
		TargetPort?: number;
		PublishedPort?: number;
		PublishMode?: string;
	}[];
};

export const endpointSpecValues = (
	stored: StoredEndpointSpec | null | undefined,
): EndpointSpecValues => ({ mode: stored?.Mode ?? "" });

/** The mode, with the stored published ports sent back unchanged: saving
    or clearing the mode keeps them. The setting is null only when there is
    neither a mode nor a port. */
export const endpointSpecInput = (
	values: EndpointSpecValues,
	stored: StoredEndpointSpec | null | undefined,
): StoredEndpointSpec | null => {
	const ports = stored?.Ports?.length ? stored.Ports : undefined;
	if (!values.mode && !ports) return null;
	return {
		...(values.mode ? { Mode: values.mode } : {}),
		...(ports ? { Ports: ports } : {}),
	};
};

/** One line for the section when an import stored published ports. */
export const endpointPortsNote = (
	stored: StoredEndpointSpec | null | undefined,
): string | null => {
	const count = stored?.Ports?.length ?? 0;
	if (count === 0) return null;
	return count === 1
		? "1 published port from an import is kept."
		: `${count} published ports from an import are kept.`;
};

// ─── Log driver ───────────────────────────────────────────────────────────

/** The drivers offered as one-click choices; `limited` is a member the
    panel doesn't trust with the drivers that reach other systems. */
export const LOG_DRIVERS = ["json-file", "local", "none", "journald", "syslog"];

export const logDriverSchema = (limited: boolean) =>
	z
		.object({
			name: z.string(),
			options: z.array(keyValueRow),
		})
		.superRefine((values, ctx) => {
			const draft = logDriverDraft(values);
			if (!draft.Name) {
				if (draft.Options.length > 0) {
					ctx.addIssue({
						code: "custom",
						path: ["name"],
						message: "Choose a log driver before setting options",
					});
				}
				return;
			}
			const problem =
				logDriverError(draft) ?? (limited ? logDriverTrustError(draft) : null);
			if (problem) {
				ctx.addIssue({ code: "custom", path: ["name"], message: problem });
			}
		});

export type LogDriverValues = { name: string; options: KeyValue[] };

export const logDriverValues = (
	stored: { Name?: string; Options?: KeyValue[] } | null | undefined,
): LogDriverValues => ({
	name: stored?.Name ?? "",
	options: (stored?.Options ?? []).map(({ key, value }) => ({ key, value })),
});

const logDriverDraft = (values: LogDriverValues) => ({
	Name: values.name.trim(),
	Options: values.options
		.map((option) => ({ key: option.key.trim(), value: option.value.trim() }))
		.filter((option) => option.key || option.value),
});

/** No driver name clears the setting, so the daemon's driver applies. */
export const logDriverInput = (
	values: LogDriverValues,
): { Name: string; Options?: KeyValue[] } | null => {
	const draft = logDriverDraft(values);
	if (!draft.Name) return null;
	return {
		Name: draft.Name,
		...(draft.Options.length > 0 ? { Options: draft.Options } : {}),
	};
};

// ─── Replicas and registry ────────────────────────────────────────────────

export const clusterSchema = z.object({
	replicas: z
		.string()
		.refine(
			(value) => /^\d+$/.test(value.trim()) && Number(value.trim()) >= 1,
			"Run at least 1 replica",
		),
	registryId: z.string(),
});

export type ClusterValues = z.infer<typeof clusterSchema>;

/** "none" is the registry choice for no registry. */
export const clusterValues = (stored: {
	replicas?: number | null;
	registryId?: string | null;
}): ClusterValues => ({
	replicas: String(stored.replicas || 1),
	registryId: stored.registryId || "none",
});

export const clusterInput = (values: ClusterValues) => ({
	replicas: Number(values.replicas.trim()),
	registryId:
		values.registryId === "none" || !values.registryId
			? undefined
			: values.registryId,
});
