import { stringify } from "yaml";
import {
	getTelemetryProviderAdapter,
	type ShippingPlan,
	type TelemetryProviderRuntimeConfig,
	type TelemetryProviderType,
	type TelemetrySignal,
	vrlString,
} from "./telemetryAdapters";

export const VECTOR_DATA_DIR_CONTAINER = "/var/lib/vector";
export const CADVISOR_PORT = 4510;
export const METRICS_SCRAPE_INTERVAL_SECS = 30;
export const LOCAL_SERVER_NAME = "Panara Cloud Server (local)";

export type VectorProvider = TelemetryProviderRuntimeConfig & {
	providerType: TelemetryProviderType;
};

type Component = Record<string, unknown>;

// Every sink refers to this one object, so the YAML writer prints it once
// under an anchor and aliases it everywhere else. A copy per sink would be
// the same settings in a different file.
const DISK_BUFFER = { type: "disk", max_size: 268_435_488, when_full: "block" };

// Mounts with no storage of their own report zero bytes, and the used ratio
// of zero bytes is NaN, which InfluxDB and CloudWatch refuse.
const VIRTUAL_FILESYSTEMS = [
	"overlay",
	"tmpfs",
	"squashfs",
	"devtmpfs",
	"nsfs",
	"proc",
	"sysfs",
	"devpts",
	"cgroup",
	"cgroup2",
	"mqueue",
	"hugetlbfs",
	"binfmt_misc",
	"debugfs",
	"tracefs",
	"securityfs",
	"pstore",
	"bpf",
	"configfs",
	"fusectl",
	"autofs",
	"efivarfs",
	"selinuxfs",
	"rpc_pipefs",
	"ramfs",
	"rootfs",
	"fuse.lxcfs",
];

// What says who a container belongs to: the event field (after
// "panara_cloud_") and the container label it is read from.
const OWNERSHIP: Array<[field: string, label: string]> = [
	["organization", "panara-cloud.organization.id"],
	["project", "panara-cloud.project"],
	["project_id", "panara-cloud.project.id"],
	["environment", "panara-cloud.environment"],
	["environment_id", "panara-cloud.environment.id"],
	["application", "panara-cloud.application"],
	["application_id", "panara-cloud.application.id"],
	["service", "panara-cloud.service"],
];

const logScopeSource = (serverName: string) =>
	[
		`.panara_cloud_server = ${vrlString(serverName)}`,
		...OWNERSHIP.map(
			([field, label]) => `.panara_cloud_${field} = .label."${label}" || ""`,
		),
	].join("\n");

// cAdvisor also exports go_*, process_* and machine_* series, which are
// dropped. It puts every allowed label on every container, empty when the
// container has none, under the label's name with "_" for other characters.
export const buildMetricsScopeTransformSource = (serverName: string): string =>
	[
		'if .namespace != "host" && !starts_with(string!(.name), "container_") { abort }',
		`.tags.panara_cloud_server = ${vrlString(serverName)}`,
		...OWNERSHIP.flatMap(([field, label]) => [
			`value = del(.tags.container_label_${label.replace(/[^a-z0-9]/g, "_")})`,
			`if is_string(value) && value != "" { .tags.panara_cloud_${field} = value }`,
		]),
		"del(.tags.id)",
	].join("\n");

// One signal's path through the collector: where events come from, the stage
// that stamps them with their owner, and how a shared host is narrowed to
// one organization.
interface Lane {
	signal: TelemetrySignal;
	providers: VectorProvider[];
	idSuffix: string;
	scopeId: string;
	sources: Record<string, Component>;
	scope: Component;
	ownedBy(organization: string): string;
}

const logsLane = (providers: VectorProvider[], serverName: string): Lane => ({
	signal: "logs",
	providers,
	idSuffix: "",
	scopeId: "panara_cloud_scope",
	sources: {
		docker_logs_source: {
			type: "docker_logs",
			docker_host: "unix:///var/run/docker.sock",
		},
	},
	scope: { source: logScopeSource(serverName) },
	ownedBy: (organization) => `.panara_cloud_organization == ${organization}`,
});

const metricsLane = (
	providers: VectorProvider[],
	serverName: string,
): Lane => ({
	signal: "metrics",
	providers,
	idSuffix: "_metrics",
	scopeId: "panara_cloud_metrics_scope",
	sources: {
		host_metrics_source: {
			type: "host_metrics",
			scrape_interval_secs: METRICS_SCRAPE_INTERVAL_SECS,
			collectors: [
				"cpu",
				"memory",
				"disk",
				"filesystem",
				"network",
				"load",
				"host",
			],
			filesystem: { filesystems: { excludes: VIRTUAL_FILESYSTEMS } },
			network: { devices: { excludes: ["veth*", "br-*", "docker*"] } },
		},
		cadvisor_source: {
			type: "prometheus_scrape",
			endpoints: [`http://127.0.0.1:${CADVISOR_PORT}/metrics`],
			scrape_interval_secs: METRICS_SCRAPE_INTERVAL_SECS,
			scrape_timeout_secs: 10,
		},
	},
	scope: {
		drop_on_abort: true,
		source: buildMetricsScopeTransformSource(serverName),
	},
	// Host metrics belong to no organization and always pass.
	ownedBy: (organization) =>
		`.namespace == "host" || .tags.panara_cloud_organization == ${organization}`,
});

const remap = (
	input: string,
	{ source, dropOnAbort }: NonNullable<ShippingPlan["remap"]>,
) => ({
	type: "remap",
	inputs: [input],
	...(dropOnAbort ? { drop_on_abort: true } : {}),
	source,
});

// `organizationId` restricts a shared host (the panel host) to that
// organization's containers; remote servers belong to a single org.
export const buildVectorConfigYaml = ({
	logProviders,
	metricsProviders,
	organizationId,
	serverName,
}: {
	logProviders: VectorProvider[];
	metricsProviders: VectorProvider[];
	organizationId?: string;
	serverName: string;
}): { yaml: string; skipped: string[] } => {
	const sources: Record<string, Component> = {};
	const transforms: Record<string, Component> = {};
	const sinks: Record<string, Component> = {};
	const skipped: string[] = [];
	const lanes = [
		logsLane(logProviders, serverName),
		metricsLane(metricsProviders, serverName),
	].filter((lane) => lane.providers.length > 0);

	// The id each lane's providers read from, once its shared stages exist.
	const upstream = new Map<Lane, string>();
	for (const lane of lanes) {
		Object.assign(sources, lane.sources);
		transforms[lane.scopeId] = {
			type: "remap",
			inputs: Object.keys(lane.sources),
			...lane.scope,
		};
		if (!organizationId) {
			upstream.set(lane, lane.scopeId);
			continue;
		}
		const filterId = `${lane.scopeId}_local_only`;
		transforms[filterId] = {
			type: "filter",
			inputs: [lane.scopeId],
			condition: lane.ownedBy(vrlString(organizationId)),
		};
		upstream.set(lane, filterId);
	}

	for (const lane of lanes) {
		const input = upstream.get(lane) as string;
		for (const provider of lane.providers) {
			const id = `${provider.telemetryProviderId}${lane.idSuffix}`;
			try {
				const plan = getTelemetryProviderAdapter(provider.providerType).plan(
					provider,
					lane.signal,
				);
				if (plan.remap)
					transforms[`transform_${id}`] = remap(input, plan.remap);
				sinks[`sink_${id}`] = {
					type: plan.sink.type,
					inputs: [plan.remap ? `transform_${id}` : input],
					...plan.sink.settings,
					buffer: DISK_BUFFER,
					...plan.sink.trailing,
				};
			} catch (error) {
				// One provider that cannot be rendered must not stop the others.
				skipped.push(
					`${provider.name}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	// Vector 0.58 expands $VAR only when started with
	// --dangerously-allow-env-var-interpolation, so a "$" in a value stays as
	// written.
	const yaml = stringify({
		data_dir: VECTOR_DATA_DIR_CONTAINER,
		sources,
		transforms,
		sinks,
	});
	return { yaml, skipped };
};

// Every credential the rendered config holds, for the agent to mask in the
// collector's output. Longest first, so a value that contains another is
// masked whole.
export const collectSecretValues = (providers: VectorProvider[]): string[] => {
	const values = new Set<string>();
	for (const provider of providers) {
		for (const slot of [
			provider.endpoint,
			provider.apiKey,
			provider.apiSecret,
		]) {
			if (slot) values.add(slot);
		}
		const { credentialFields } = getTelemetryProviderAdapter(
			provider.providerType,
		);
		for (const field of credentialFields) {
			const value = provider.extraConfig?.[field.key];
			if (field.type === "password" && typeof value === "string" && value) {
				values.add(value);
			}
		}
	}
	return [...values].sort((a, b) => b.length - a.length);
};
