import type { Infer } from "convex/values";
import { ConvexError } from "convex/values";
import type {
	telemetryProviderType,
	telemetrySignal,
} from "../../tables/platform";
import { providerFetch } from "./fetch";

export type TelemetrySignal = Infer<typeof telemetrySignal>;
export type TelemetryProviderType = Infer<typeof telemetryProviderType>;

const SIGNAL_ORDER: TelemetrySignal[] = ["logs", "metrics"];

// A provider as it is stored: the three credential slots decrypted, and the
// rest of its form in `extraConfig`.
export interface TelemetryProviderRuntimeConfig {
	telemetryProviderId: string;
	name: string;
	signals: TelemetrySignal[];
	endpoint: string | null;
	apiKey: string | null;
	apiSecret: string | null;
	extraConfig: Record<string, unknown> | null;
}

type FieldKind = "text" | "password" | "url";

interface CredentialField {
	key: string;
	label: string;
	type: FieldKind;
	required: boolean;
	signal?: TelemetrySignal;
	placeholder?: string;
	helpText?: string;
	fullWidth?: boolean;
}

// How one signal leaves the collector: an optional VRL program run on each
// event, then the sink. The config builder adds ids, inputs and the buffer.
export interface ShippingPlan {
	remap?: { source: string; dropOnAbort?: boolean };
	sink: {
		type: string;
		settings: Record<string, unknown>;
		// Settings written after the buffer. Only Elasticsearch's index has
		// them, and moving it would change a file hosts already run.
		trailing?: Record<string, unknown>;
	};
}

export interface TelemetryProviderAdapter {
	type: TelemetryProviderType;
	label: string;
	docsUrl: string;
	signals: TelemetrySignal[];
	credentialFields: CredentialField[];
	validateConfig?(config: TelemetryProviderRuntimeConfig): void;
	plan(
		config: TelemetryProviderRuntimeConfig,
		signal: TelemetrySignal,
	): ShippingPlan;
	// Absent for AWS CloudWatch: its test needs the AWS SDK and runs in a Node
	// action.
	testConnection?(config: TelemetryProviderRuntimeConfig): Promise<void>;
}

type Config = TelemetryProviderRuntimeConfig;

const fieldOf =
	(type: FieldKind) =>
	(
		key: string,
		label: string,
		options: Partial<Omit<CredentialField, "key" | "label" | "type">> = {},
	): CredentialField => ({ key, label, type, required: false, ...options });

const text = fieldOf("text");
const password = fieldOf("password");
const url = fieldOf("url");

export const stringValue = (value: unknown): string =>
	typeof value === "string" ? value.trim() : "";

// An extraConfig entry exactly as saved; anything that is not text reads as
// blank.
const saved = (config: Config, key: string): string => {
	const value = config.extraConfig?.[key];
	return typeof value === "string" ? value : "";
};

const trimmed = (config: Config, key: string) => saved(config, key).trim();

const wants = (config: Config, signal: TelemetrySignal) =>
	config.signals.includes(signal);

// A declaration, not an arrow: TypeScript narrows after a call only then.
function fail(message: string): never {
	throw new ConvexError(message);
}

// VRL string literals take JSON's escapes except \b, \f and \uXXXX, which is
// what JSON writes for control characters, so those are left out.
export const vrlString = (value: string): string =>
	JSON.stringify(
		[...value]
			.filter((character) => {
				const code = character.charCodeAt(0);
				return code > 0x1f && code !== 0x7f;
			})
			.join(""),
	);

const withScheme = (endpoint: string) =>
	endpoint === "" || /^https?:\/\//.test(endpoint)
		? endpoint
		: `https://${endpoint}`;

const sinkEndpoint = (config: Config) => withScheme(config.endpoint ?? "");

const apiBase = (config: Config) => sinkEndpoint(config).replace(/\/$/, "");

const basic = (user: string, secret: string) => {
	const bytes = new TextEncoder().encode(`${user}:${secret}`);
	return `Basic ${btoa(String.fromCharCode(...bytes))}`;
};

const JSON_BODY = "application/json";

// The scope fields the collector stamps on every event, in the order Loki
// labels and Datadog tags list them.
const SCOPE = [
	"project",
	"environment",
	"application",
	"organization",
	"server",
];

const loki: Omit<TelemetryProviderAdapter, "type"> = {
	label: "Grafana Loki",
	docsUrl: "https://grafana.com/docs/loki/latest/",
	signals: ["logs"],
	credentialFields: [
		url("endpoint", "Endpoint", {
			required: true,
			placeholder: "https://loki.example.com",
			helpText:
				"Base URL of your Loki instance (push API). Loki only takes logs; for Grafana Cloud metrics, add a Prometheus remote write provider with the Prometheus Instance ID.",
		}),
		text("username", "User / Instance ID", {
			helpText:
				"Leave blank for an unauthenticated Loki. For Grafana Cloud, this is your numeric Instance ID.",
		}),
		password("apiKey", "Password / API Token", {
			helpText:
				"Leave blank for an unauthenticated Loki. For Grafana Cloud, use an API token here.",
		}),
		text("tenantId", "Tenant ID", {
			helpText: "Only if your Loki runs in multi-tenant mode.",
			fullWidth: true,
		}),
	],
	plan(config) {
		const tenant = saved(config, "tenantId");
		const settings: Record<string, unknown> = {
			endpoint: sinkEndpoint(config),
			encoding: { codec: "json" },
			labels: Object.fromEntries(
				SCOPE.map((name) => [
					`panara_cloud_${name}`,
					`{{ panara_cloud_${name} }}`,
				]),
			),
		};
		if (tenant) settings.tenant_id = tenant;
		if (config.apiKey) {
			settings.auth = {
				strategy: "basic",
				user: saved(config, "username"),
				password: config.apiKey,
			};
		}
		return { sink: { type: "loki", settings } };
	},
	async testConnection(config) {
		if (!config.endpoint) fail("Loki endpoint is required");
		const tenant = saved(config, "tenantId");
		const headers: Record<string, string> = { "Content-Type": JSON_BODY };
		if (config.apiKey) {
			headers.Authorization = basic(saved(config, "username"), config.apiKey);
		}
		if (tenant) headers["X-Scope-OrgID"] = tenant;
		const line = [`${Date.now()}000000`, "panara-cloud-connection-test"];
		const response = await providerFetch(
			`${apiBase(config)}/loki/api/v1/push`,
			{
				method: "POST",
				headers,
				body: JSON.stringify({
					streams: [{ stream: { panara_cloud_test: "true" }, values: [line] }],
				}),
			},
		);
		if (!response.ok) {
			fail(`Loki push test failed with status ${response.status}`);
		}
	},
};

const datadogSite = (config: Config) => {
	const site = saved(config, "site");
	if (!site) return "datadoghq.com";
	return site
		.trim()
		.replace(/^https?:\/\//, "")
		.replace(/\/+$/, "");
};

// Datadog reads tags from one comma-separated field, so a comma inside a
// value would split it.
const DATADOG_TAGS = [
	"tags = []",
	...SCOPE.map((name) => {
		const field = `panara_cloud_${name}`;
		return `if .${field} != "" { tags = push(tags, "${field}:" + replace(to_string!(.${field}), ",", "_")) }`;
	}),
	'.ddtags = join!(tags, ",")',
].join("\n");

const datadog: Omit<TelemetryProviderAdapter, "type"> = {
	label: "Datadog",
	docsUrl: "https://docs.datadoghq.com/logs/",
	signals: ["logs", "metrics"],
	credentialFields: [
		password("apiKey", "API Key", { required: true, fullWidth: true }),
		text("site", "Site", {
			placeholder: "datadoghq.com",
			helpText: "E.g. datadoghq.com (US1) or datadoghq.eu (EU).",
			fullWidth: true,
		}),
	],
	plan(config, signal) {
		const settings = {
			default_api_key: config.apiKey ?? "",
			site: datadogSite(config),
		};
		return signal === "metrics"
			? { sink: { type: "datadog_metrics", settings } }
			: {
					remap: { source: DATADOG_TAGS },
					sink: { type: "datadog_logs", settings },
				};
	},
	async testConnection(config) {
		if (!config.apiKey) fail("Datadog API key is required");
		const response = await providerFetch(
			`https://api.${datadogSite(config)}/api/v1/validate`,
			{ headers: { "DD-API-KEY": config.apiKey } },
		);
		if (!response.ok) {
			fail(`Datadog API key validation failed with status ${response.status}`);
		}
	},
};

const betterStack: Omit<TelemetryProviderAdapter, "type"> = {
	label: "Better Stack",
	docsUrl: "https://betterstack.com/docs/logs/vector/",
	signals: ["logs", "metrics"],
	credentialFields: [
		password("apiKey", "Source Token", {
			required: true,
			helpText:
				"Bearer token from your Better Stack source. Testing the connection sends a real test log and/or metric to your account. Not every source accepts metrics; if yours does not, create a second provider for metrics with a source that does.",
			fullWidth: true,
		}),
		url("endpoint", "Ingesting Host", {
			required: true,
			placeholder: "in.logs.betterstack.com",
			helpText:
				"Shown next to the Source Token when you create the source. Paste it as-is, no https:// needed.",
		}),
	],
	plan(config, signal) {
		const metrics = signal === "metrics";
		return {
			// Better Stack reads the event time from `dt`.
			...(metrics ? {} : { remap: { source: ".dt = del(.timestamp)" } }),
			sink: {
				type: "http",
				settings: {
					method: "post",
					uri: `${apiBase(config)}/${metrics ? "metrics" : ""}`,
					encoding: { codec: "json" },
					compression: "gzip",
					auth: { strategy: "bearer", token: config.apiKey ?? "" },
				},
			},
		};
	},
	async testConnection(config) {
		if (!config.endpoint || !config.apiKey) {
			fail("Better Stack ingesting host and source token are required");
		}
		const post = (path: string, payload: unknown) =>
			providerFetch(`${apiBase(config)}/${path}`, {
				method: "POST",
				headers: {
					"Content-Type": JSON_BODY,
					Authorization: `Bearer ${config.apiKey}`,
				},
				body: JSON.stringify(payload),
			});
		if (wants(config, "logs")) {
			const response = await post("", {
				message: "panara-cloud-connection-test",
				panara_cloud_test: true,
			});
			if (!response.ok) {
				fail(`Better Stack test event failed with status ${response.status}`);
			}
		}
		if (wants(config, "metrics")) {
			const response = await post("metrics", [
				{ name: "panara_cloud_test", gauge: { value: 1 } },
			]);
			if (!response.ok) {
				fail(
					`Better Stack test metric failed with status ${response.status}; this source may not accept metrics`,
				);
			}
		}
	},
};

const ELASTIC_METRICS_INDEX = "panara-cloud-metrics-%Y.%m.%d";

// A username with a password is basic auth, a password alone is an API key,
// neither is an open cluster.
type ElasticLogin =
	| { user: string; password: string }
	| { apiKey: string }
	| null;

const elasticLogin = (config: Config): ElasticLogin => {
	const user = saved(config, "username");
	const secret = config.apiKey;
	if (!secret) {
		return user
			? fail(
					"A Password / API Key is required when Username is set (leave both blank for no auth).",
				)
			: null;
	}
	return user ? { user, password: secret } : { apiKey: secret };
};

const elasticsearch: Omit<TelemetryProviderAdapter, "type"> = {
	label: "Elasticsearch / OpenSearch",
	docsUrl:
		"https://vector.dev/docs/reference/configuration/sinks/elasticsearch/",
	signals: ["logs", "metrics"],
	credentialFields: [
		url("endpoint", "Endpoint", {
			required: true,
			placeholder: "https://elasticsearch.example.com:9200",
		}),
		text("username", "Username", {
			helpText: "Leave blank to use an API key instead of basic auth.",
		}),
		password("apiKey", "Password / API Key", {
			helpText:
				"Password for Username, or an API key alone. Leave both blank for no auth.",
			fullWidth: true,
		}),
		text("index", "Index", {
			signal: "logs",
			placeholder: "vector-%Y.%m.%d",
			helpText: "Defaults to vector-%Y.%m.%d, a daily index.",
			fullWidth: true,
		}),
		text("metricsIndex", "Metrics index", {
			signal: "metrics",
			placeholder: ELASTIC_METRICS_INDEX,
			helpText: `Defaults to ${ELASTIC_METRICS_INDEX}, a daily index. Keep it separate from the logs index.`,
			fullWidth: true,
		}),
	],
	validateConfig(config) {
		elasticLogin(config);
	},
	plan(config, signal) {
		const login = elasticLogin(config);
		const settings: Record<string, unknown> = {
			endpoints: [sinkEndpoint(config)],
			api_version: "v8",
		};
		if (login && "user" in login) {
			settings.auth = { strategy: "basic", ...login };
		} else if (login) {
			settings.request = {
				headers: { Authorization: `ApiKey ${login.apiKey}` },
			};
		}
		if (signal === "metrics") {
			const index = saved(config, "metricsIndex") || ELASTIC_METRICS_INDEX;
			return {
				sink: {
					type: "elasticsearch",
					settings,
					trailing: { bulk: { index } },
				},
			};
		}
		const index = saved(config, "index");
		return {
			// A nested label object would map differently for every container.
			remap: { source: "if exists(.label) { .label = encode_json(.label) }" },
			sink: {
				type: "elasticsearch",
				settings,
				...(index ? { trailing: { bulk: { index } } } : {}),
			},
		};
	},
	async testConnection(config) {
		if (!config.endpoint) fail("Elasticsearch/OpenSearch endpoint is required");
		const login = elasticLogin(config);
		const headers: Record<string, string> = {};
		if (login) {
			headers.Authorization =
				"user" in login
					? basic(login.user, login.password)
					: `ApiKey ${login.apiKey}`;
		}
		const response = await providerFetch(`${apiBase(config)}/_cluster/health`, {
			headers,
		});
		if (!response.ok) {
			fail(
				`Elasticsearch/OpenSearch health check failed with status ${response.status}`,
			);
		}
	},
};

// HEC answers with a code of its own beside the HTTP status: 0 is success, 7
// an index the token may not write to.
const splunkMetricTest = async (config: Config, authorization: string) => {
	const index = trimmed(config, "metricsIndex");
	if (!index) fail("Splunk metrics index is required");
	const response = await providerFetch(
		`${apiBase(config)}/services/collector`,
		{
			method: "POST",
			headers: { Authorization: authorization, "Content-Type": JSON_BODY },
			body: JSON.stringify({
				time: Math.floor(Date.now() / 1000),
				event: "metric",
				source: "panara-cloud",
				index,
				fields: { metric_name: "panara-cloud.test", _value: 1 },
			}),
		},
	);
	const { status } = response;
	if (status === 401 || status === 403) {
		fail(`Splunk rejected the HEC token (status ${status})`);
	}
	const answer: { code?: number; text?: string } | null = await response
		.json()
		.catch(() => null);
	if (answer?.code === 7) {
		fail(`The HEC token can't write to the metrics index "${index}"`);
	}
	if (!response.ok || (answer && answer.code !== 0)) {
		const detail = answer?.text ? `: ${answer.text}` : "";
		fail(`Splunk metric test failed with status ${status}${detail}`);
	}
};

const splunk: Omit<TelemetryProviderAdapter, "type"> = {
	label: "Splunk HTTP Event Collector",
	docsUrl:
		"https://vector.dev/docs/reference/configuration/sinks/splunk_hec_logs/",
	signals: ["logs", "metrics"],
	credentialFields: [
		url("endpoint", "Endpoint", {
			required: true,
			placeholder: "https://splunk.example.com:8088",
			helpText: "Base URL of your Splunk instance, including the HEC port.",
		}),
		password("apiKey", "HEC Token", { required: true }),
		text("index", "Index", { signal: "logs" }),
		text("sourcetype", "Source Type", {
			signal: "logs",
			placeholder: "httpevent",
		}),
		text("metricsIndex", "Metrics index", {
			required: true,
			signal: "metrics",
			placeholder: "panara_cloud_metrics",
			helpText:
				"An index of type Metrics the token can write to (Allowed Indexes). If the token can't, create a second Splunk provider for metrics with another token. Testing the connection writes a real data point.",
			fullWidth: true,
		}),
	],
	plan(config, signal) {
		const settings: Record<string, unknown> = {
			endpoint: sinkEndpoint(config),
			default_token: config.apiKey ?? "",
		};
		if (signal === "metrics") {
			settings.index = trimmed(config, "metricsIndex");
			settings.source = "panara-cloud";
			settings.sourcetype = "panara-cloud:metrics";
			return { sink: { type: "splunk_hec_metrics", settings } };
		}
		settings.encoding = { codec: "json" };
		for (const key of ["index", "sourcetype"]) {
			const value = saved(config, key);
			if (value) settings[key] = value;
		}
		return { sink: { type: "splunk_hec_logs", settings } };
	},
	async testConnection(config) {
		if (!config.endpoint || !config.apiKey) {
			fail("Splunk endpoint and HEC token are required");
		}
		const authorization = `Splunk ${config.apiKey}`;
		if (wants(config, "logs")) {
			const response = await providerFetch(
				`${apiBase(config)}/services/collector/health`,
				{ headers: { Authorization: authorization } },
			);
			if (!response.ok) {
				fail(`Splunk HEC health check failed with status ${response.status}`);
			}
		}
		if (wants(config, "metrics")) await splunkMetricTest(config, authorization);
	},
};

const influxdb: Omit<TelemetryProviderAdapter, "type"> = {
	label: "InfluxDB",
	docsUrl:
		"https://vector.dev/docs/reference/configuration/sinks/influxdb_metrics/",
	signals: ["metrics"],
	credentialFields: [
		url("endpoint", "URL", {
			required: true,
			placeholder: "http://influxdb.example.com:8086",
			helpText: "http://host:8086 or your InfluxDB Cloud URL.",
			fullWidth: true,
		}),
		text("org", "Organization", {
			required: true,
			helpText: "InfluxDB 3 ignores it but the API requires it.",
		}),
		text("bucket", "Bucket", {
			required: true,
			helpText: "Bucket (2.x) or database (3.x).",
		}),
		password("apiKey", "API token", {
			required: true,
			helpText:
				"A token with write access to the bucket. Testing the connection writes a real data point.",
			fullWidth: true,
		}),
	],
	plan: (config) => ({
		sink: {
			type: "influxdb_metrics",
			settings: {
				endpoint: sinkEndpoint(config),
				org: trimmed(config, "org"),
				bucket: trimmed(config, "bucket"),
				token: config.apiKey ?? "",
				default_namespace: "panara-cloud",
				version: "2",
			},
		},
	}),
	async testConnection(config) {
		const org = trimmed(config, "org");
		const bucket = trimmed(config, "bucket");
		if (!config.endpoint || !config.apiKey || !org || !bucket) {
			fail("InfluxDB URL, organization, bucket and token are required");
		}
		const target = new URLSearchParams({ org, bucket, precision: "s" });
		const seconds = Math.floor(Date.now() / 1000);
		const { ok, status } = await providerFetch(
			`${apiBase(config)}/api/v2/write?${target}`,
			{
				method: "POST",
				headers: {
					"Content-Type": "text/plain; charset=utf-8",
					Authorization: `Token ${config.apiKey}`,
				},
				body: `panara_cloud_test,panara_cloud_test=true value=1 ${seconds}`,
			},
		);
		if (status === 401 || status === 403) {
			fail(`InfluxDB rejected the token (status ${status})`);
		}
		if (status === 404) {
			fail("InfluxDB organization or bucket not found (status 404)");
		}
		if (!ok) fail(`InfluxDB write test failed with status ${status}`);
	},
};

// CloudWatch bills per metric, so only these series are sent.
const CLOUDWATCH_SERIES = [
	"cpu_seconds_total",
	"memory_used_bytes",
	"memory_total_bytes",
	"filesystem_used_bytes",
	"filesystem_total_bytes",
	"network_receive_bytes_total",
	"network_transmit_bytes_total",
	"load1",
	"load5",
	"load15",
	"container_cpu_usage_seconds_total",
	"container_memory_usage_bytes",
	"container_network_receive_bytes_total",
	"container_network_transmit_bytes_total",
];

const CLOUDWATCH_STREAM = "{{ container_name }}";

export const resolveCloudwatchNamespace = (
	config: TelemetryProviderRuntimeConfig,
) => {
	const namespace = trimmed(config, "metricsNamespace");
	return namespace.startsWith("AWS/")
		? fail("The metrics namespace cannot start with AWS/")
		: namespace;
};

const cloudwatch: Omit<TelemetryProviderAdapter, "type"> = {
	label: "AWS CloudWatch",
	docsUrl:
		"https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/WhatIsCloudWatchLogs.html",
	signals: ["logs", "metrics"],
	credentialFields: [
		text("apiKey", "Access Key ID", { required: true }),
		password("apiSecret", "Secret Access Key", { required: true }),
		text("region", "Region", { required: true, placeholder: "us-east-1" }),
		text("logGroup", "Log Group Name", {
			required: true,
			signal: "logs",
			placeholder: "/panara-cloud/logs",
			helpText: "Created automatically on first write if it doesn't exist.",
			fullWidth: true,
		}),
		text("logStream", "Log Stream Name Template", {
			signal: "logs",
			placeholder: CLOUDWATCH_STREAM,
			helpText:
				"Vector event template. Defaults to one stream per container name if left blank.",
			fullWidth: true,
		}),
		text("metricsNamespace", "Metrics namespace", {
			required: true,
			signal: "metrics",
			placeholder: "Panara Cloud",
			helpText:
				"E.g. Panara Cloud. Cannot start with AWS/. The IAM user needs cloudwatch:PutMetricData; testing the connection writes a real data point.",
			fullWidth: true,
		}),
	],
	validateConfig(config) {
		if (wants(config, "metrics")) resolveCloudwatchNamespace(config);
	},
	plan(config, signal) {
		const account = {
			region: trimmed(config, "region"),
			auth: {
				access_key_id: config.apiKey ?? "",
				secret_access_key: config.apiSecret ?? "",
			},
		};
		if (signal === "logs") {
			return {
				sink: {
					type: "aws_cloudwatch_logs",
					settings: {
						group_name: saved(config, "logGroup"),
						stream_name: saved(config, "logStream") || CLOUDWATCH_STREAM,
						region: account.region,
						encoding: { codec: "json" },
						auth: account.auth,
					},
				},
			};
		}
		const namespace = resolveCloudwatchNamespace(config);
		return {
			remap: {
				dropOnAbort: true,
				source: [
					`if !includes(${JSON.stringify(CLOUDWATCH_SERIES)}, .name) { abort }`,
					`.namespace = ${vrlString(namespace)}`,
				].join("\n"),
			},
			sink: {
				type: "aws_cloudwatch_metrics",
				settings: { default_namespace: namespace, ...account },
			},
		};
	},
};

const remoteWriteUrl = (endpoint: string | null) => {
	let parsed: URL | null = null;
	try {
		parsed = new URL(endpoint ?? "");
	} catch {
		// Reported below, with a scheme that is not http(s).
	}
	return parsed && /^https?:$/.test(parsed.protocol)
		? parsed
		: fail("Remote write URL must be a valid http(s) URL");
};

const prometheus: Omit<TelemetryProviderAdapter, "type"> = {
	label: "Prometheus remote write",
	docsUrl:
		"https://vector.dev/docs/reference/configuration/sinks/prometheus_remote_write/",
	signals: ["metrics"],
	credentialFields: [
		url("endpoint", "Remote write URL", {
			required: true,
			placeholder: "http://prometheus.example.com:9090/api/v1/write",
			helpText:
				"Prometheus: http://host:9090/api/v1/write (start it with --web.enable-remote-write-receiver). Grafana Cloud: the /api/prom/push URL from the Prometheus card. Mimir: http://host:9009/api/v1/push. VictoriaMetrics: http://host:8428/api/v1/write.",
			fullWidth: true,
		}),
		text("username", "Username / Instance ID", {
			helpText:
				"Leave blank if the endpoint needs no auth. Grafana Cloud: the Prometheus Instance ID (not the Loki one).",
		}),
		password("apiKey", "Password / Token", {
			helpText:
				"With a username it is sent as basic auth; alone, as a bearer token. Grafana Cloud: an Access Policy token with metrics:write.",
		}),
		text("tenantId", "Tenant ID", {
			helpText: "Only for multi-tenant Mimir/Cortex (X-Scope-OrgID header).",
			fullWidth: true,
		}),
	],
	validateConfig(config) {
		remoteWriteUrl(config.endpoint);
	},
	plan(config) {
		const tenant = trimmed(config, "tenantId");
		const user = trimmed(config, "username");
		const settings: Record<string, unknown> = {
			endpoint: config.endpoint ?? "",
			// Vector's health check is an empty POST, which Prometheus and Mimir
			// answer with 400.
			healthcheck: { enabled: false },
		};
		if (tenant) settings.tenant_id = tenant;
		if (config.apiKey) {
			settings.auth = user
				? { strategy: "basic", user, password: config.apiKey }
				: { strategy: "bearer", token: config.apiKey };
		}
		return { sink: { type: "prometheus_remote_write", settings } };
	},
	async testConnection(config) {
		const target = remoteWriteUrl(config.endpoint);
		const tenant = trimmed(config, "tenantId");
		const user = trimmed(config, "username");
		const headers: Record<string, string> = {
			"Content-Type": "application/x-protobuf",
			"Content-Encoding": "snappy",
			"X-Prometheus-Remote-Write-Version": "0.1.0",
		};
		if (config.apiKey) {
			headers.Authorization = user
				? basic(user, config.apiKey)
				: `Bearer ${config.apiKey}`;
		}
		if (tenant) headers["X-Scope-OrgID"] = tenant;
		// A real write is snappy-compressed protobuf. An empty body gets as far
		// as the decoder, so 400 means the path and the credentials passed.
		const { ok, status } = await providerFetch(target.toString(), {
			method: "POST",
			headers,
		});
		if (ok || status === 400) return;
		if (status === 401 || status === 403) {
			fail(`Remote write endpoint rejected the credentials (status ${status})`);
		}
		if (status === 404 || status === 405) {
			fail(
				`Remote write endpoint not found at this URL (status ${status}). Check the path`,
			);
		}
		fail(`Remote write test failed with status ${status}`);
	},
};

const newRelicRegion = (config: Config): "us" | "eu" => {
	const region = trimmed(config, "region").toLowerCase() || "us";
	return region === "us" || region === "eu"
		? region
		: fail('New Relic region must be "us" or "eu"');
};

const newRelic: Omit<TelemetryProviderAdapter, "type"> = {
	label: "New Relic",
	docsUrl:
		"https://docs.newrelic.com/docs/data-apis/ingest-apis/metric-api/introduction-metric-api/",
	signals: ["metrics"],
	credentialFields: [
		password("apiKey", "License key", {
			required: true,
			helpText:
				"An INGEST - LICENSE key. Testing the connection sends a real data point.",
			fullWidth: true,
		}),
		text("accountId", "Account ID", {
			required: true,
			placeholder: "1234567",
			helpText: "The numeric account ID.",
		}),
		text("region", "Region", {
			placeholder: "us",
			helpText: "us (default) or eu.",
		}),
	],
	validateConfig(config) {
		newRelicRegion(config);
	},
	plan: (config) => ({
		sink: {
			type: "new_relic",
			settings: {
				api: "metrics",
				license_key: config.apiKey ?? "",
				account_id: trimmed(config, "accountId"),
				region: newRelicRegion(config),
			},
		},
	}),
	async testConnection(config) {
		if (!config.apiKey) fail("New Relic license key is required");
		const host =
			newRelicRegion(config) === "eu"
				? "metric-api.eu.newrelic.com"
				: "metric-api.newrelic.com";
		const gauge = {
			name: "panara-cloud.test",
			type: "gauge",
			value: 1,
			timestamp: Math.floor(Date.now() / 1000),
			attributes: { panara_cloud_test: "true" },
		};
		const { ok, status } = await providerFetch(`https://${host}/metric/v1`, {
			method: "POST",
			headers: { "Content-Type": JSON_BODY, "Api-Key": config.apiKey },
			body: JSON.stringify([{ metrics: [gauge] }]),
		});
		if (status === 403) fail("New Relic rejected the license key (status 403)");
		if (!ok) fail(`New Relic metric test failed with status ${status}`);
	},
};

// In the order the provider picker lists them.
const PROVIDERS: Array<
	[TelemetryProviderType, Omit<TelemetryProviderAdapter, "type">]
> = [
	["loki", loki],
	["prometheus_remote_write", prometheus],
	["new_relic", newRelic],
	["influxdb", influxdb],
	["datadog", datadog],
	["aws_cloudwatch", cloudwatch],
	["splunk_hec", splunk],
	["elasticsearch", elasticsearch],
	["betterstack", betterStack],
];

const ADAPTERS = new Map<TelemetryProviderType, TelemetryProviderAdapter>(
	PROVIDERS.map(([type, provider]) => [type, { type, ...provider }]),
);

export const getTelemetryProviderAdapter = (
	type: TelemetryProviderType,
): TelemetryProviderAdapter => ADAPTERS.get(type) as TelemetryProviderAdapter;

export const availableTelemetryTypes = () =>
	[...ADAPTERS.values()].map(
		({ type, label, docsUrl, credentialFields, signals }) => ({
			type,
			label,
			docsUrl,
			credentialFields,
			signals,
		}),
	);

export const sortSignals = (signals: TelemetrySignal[]) =>
	SIGNAL_ORDER.filter((signal) => signals.includes(signal));

export const assertSignalsSupported = (
	providerType: TelemetryProviderType,
	signals: TelemetrySignal[],
) => {
	const adapter = getTelemetryProviderAdapter(providerType);
	if (signals.length === 0) fail("Select at least one signal");
	if (new Set(signals).size < signals.length) {
		fail("A signal can only be selected once");
	}
	const refused = signals.filter((signal) => !adapter.signals.includes(signal));
	if (refused.length > 0) {
		fail(`${adapter.label} cannot send ${refused.join(", ")}`);
	}
};

const CREDENTIAL_SLOTS = ["endpoint", "apiKey", "apiSecret"] as const;

type SlotName = (typeof CREDENTIAL_SLOTS)[number];

export const assertRequiredCredentialFields = (
	providerType: TelemetryProviderType,
	signals: TelemetrySignal[],
	values: {
		endpoint?: string | null;
		apiKey?: string | null;
		apiSecret?: string | null;
		extraConfig?: Record<string, unknown> | null;
	},
) => {
	const adapter = getTelemetryProviderAdapter(providerType);
	if (values.endpoint && /\s/.test(values.endpoint)) {
		fail("Endpoint cannot contain whitespace");
	}
	// A credential slot is never read from extraConfig, even when it is blank.
	const entered = (key: string): unknown =>
		CREDENTIAL_SLOTS.includes(key as SlotName)
			? values[key as SlotName]
			: values.extraConfig?.[key];
	const missing = adapter.credentialFields.filter((field) => {
		if (!field.required) return false;
		if (field.signal && !signals.includes(field.signal)) return false;
		const value = entered(field.key);
		return value === undefined || value === null || value === "";
	});
	if (missing.length > 0) {
		const labels = missing.map((field) => field.label).join(", ");
		fail(`Missing required field(s) for ${adapter.label}: ${labels}`);
	}
	adapter.validateConfig?.({
		telemetryProviderId: "validate",
		name: "",
		signals,
		endpoint: values.endpoint ?? null,
		apiKey: values.apiKey ?? null,
		apiSecret: values.apiSecret ?? null,
		extraConfig: values.extraConfig ?? null,
	});
};
