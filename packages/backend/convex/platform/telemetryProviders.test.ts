import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setHostResolverForTests } from "./lib/fetch";
import {
	assertRequiredCredentialFields,
	assertSignalsSupported,
	availableTelemetryTypes,
	getTelemetryProviderAdapter,
	resolveCloudwatchNamespace,
	sortSignals,
	stringValue,
	type TelemetryProviderRuntimeConfig,
	type TelemetryProviderType,
	type TelemetrySignal,
	vrlString,
} from "./lib/telemetryAdapters";

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5, 678);

type Reply = { status: number; body?: string };

let replies: Reply[] = [];
let requests: {
	url: string;
	method?: string;
	headers?: unknown;
	body?: unknown;
}[] = [];

beforeEach(() => {
	replies = [];
	requests = [];
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	setHostResolverForTests(async () => ["93.184.216.34"]);
	vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
		requests.push({
			url,
			method: init.method,
			headers: init.headers,
			body: init.body,
		});
		const reply = replies.shift() ?? { status: 200, body: "{}" };
		return new Response(reply.status === 204 ? null : (reply.body ?? ""), {
			status: reply.status,
		});
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const config = (
	fields: Partial<TelemetryProviderRuntimeConfig> = {},
): TelemetryProviderRuntimeConfig => ({
	telemetryProviderId: "p",
	name: "p",
	signals: ["logs", "metrics"],
	endpoint: null,
	apiKey: null,
	apiSecret: null,
	extraConfig: null,
	...fields,
});

const runTest = async (
	type: TelemetryProviderType,
	fields: Partial<TelemetryProviderRuntimeConfig>,
	...queued: Reply[]
) => {
	replies = queued;
	requests = [];
	await getTelemetryProviderAdapter(type).testConnection?.(config(fields));
	return requests;
};

const failure = async (
	type: TelemetryProviderType,
	fields: Partial<TelemetryProviderRuntimeConfig>,
	...queued: Reply[]
) => {
	try {
		await runTest(type, fields, ...queued);
	} catch (error) {
		expect(error).toBeInstanceOf(ConvexError);
		return (error as ConvexError<string>).data;
	}
	return "no error";
};

describe("connection test requests", () => {
	test("Loki pushes one line, with basic auth and a tenant when set", async () => {
		expect(
			await runTest("loki", {
				endpoint: "loki.example.com/",
				apiKey: "tökén",
				extraConfig: { username: "1234", tenantId: "tenant-a" },
			}),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": "{"streams":[{"stream":{"panara_cloud_test":"true"},"values":[["1767323045678000000","panara-cloud-connection-test"]]}]}",
			    "headers": {
			      "Authorization": "Basic MTIzNDp0w7Zrw6lu",
			      "Content-Type": "application/json",
			      "X-Scope-OrgID": "tenant-a",
			    },
			    "method": "POST",
			    "url": "https://loki.example.com/loki/api/v1/push",
			  },
			]
		`);
		expect(
			await runTest("loki", {
				endpoint: "http://loki.example.com/base/",
				apiKey: "token",
				extraConfig: { username: 7, tenantId: "" },
			}),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": "{"streams":[{"stream":{"panara_cloud_test":"true"},"values":[["1767323045678000000","panara-cloud-connection-test"]]}]}",
			    "headers": {
			      "Authorization": "Basic OnRva2Vu",
			      "Content-Type": "application/json",
			    },
			    "method": "POST",
			    "url": "http://loki.example.com/base/loki/api/v1/push",
			  },
			]
		`);
		expect(
			(await runTest("loki", { endpoint: "http://loki.example.com" }))[0]
				?.headers,
		).toEqual({ "Content-Type": "application/json" });
		expect(await failure("loki", {})).toBe("Loki endpoint is required");
		expect(
			await failure("loki", { endpoint: "l.example.com" }, { status: 401 }),
		).toBe("Loki push test failed with status 401");
	});

	test("Datadog validates the key against the site's API", async () => {
		expect(
			await runTest("datadog", {
				apiKey: "dd-key",
				extraConfig: { site: " https://datadoghq.eu// " },
			}),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": undefined,
			    "headers": {
			      "DD-API-KEY": "dd-key",
			    },
			    "method": undefined,
			    "url": "https://api.datadoghq.eu/api/v1/validate",
			  },
			]
		`);
		expect((await runTest("datadog", { apiKey: "dd-key" }))[0]?.url).toBe(
			"https://api.datadoghq.com/api/v1/validate",
		);
		expect(await failure("datadog", {})).toBe("Datadog API key is required");
		expect(await failure("datadog", { apiKey: "k" }, { status: 403 })).toBe(
			"Datadog API key validation failed with status 403",
		);
	});

	test("Better Stack sends a test log and a test metric", async () => {
		const fields = { endpoint: "in.logs.example.com/", apiKey: "bs-token" };
		expect(await runTest("betterstack", fields)).toMatchInlineSnapshot(`
			[
			  {
			    "body": "{"message":"panara-cloud-connection-test","panara_cloud_test":true}",
			    "headers": {
			      "Authorization": "Bearer bs-token",
			      "Content-Type": "application/json",
			    },
			    "method": "POST",
			    "url": "https://in.logs.example.com/",
			  },
			  {
			    "body": "[{"name":"panara_cloud_test","gauge":{"value":1}}]",
			    "headers": {
			      "Authorization": "Bearer bs-token",
			      "Content-Type": "application/json",
			    },
			    "method": "POST",
			    "url": "https://in.logs.example.com/metrics",
			  },
			]
		`);
		expect(
			(await runTest("betterstack", { ...fields, signals: ["metrics"] })).map(
				(request) => request.url,
			),
		).toEqual(["https://in.logs.example.com/metrics"]);
		expect(
			(await runTest("betterstack", { ...fields, signals: ["logs"] })).map(
				(request) => request.url,
			),
		).toEqual(["https://in.logs.example.com/"]);
		expect(await failure("betterstack", { apiKey: "t" })).toBe(
			"Better Stack ingesting host and source token are required",
		);
		expect(await failure("betterstack", { endpoint: "h.example.com" })).toBe(
			"Better Stack ingesting host and source token are required",
		);
		expect(await failure("betterstack", fields, { status: 500 })).toBe(
			"Better Stack test event failed with status 500",
		);
		expect(
			await failure("betterstack", fields, { status: 202 }, { status: 404 }),
		).toBe(
			"Better Stack test metric failed with status 404; this source may not accept metrics",
		);
	});

	test("Elasticsearch asks for cluster health with the right kind of auth", async () => {
		expect(
			await runTest("elasticsearch", {
				endpoint: "es.example.com:9200/",
				apiKey: "pässword",
				extraConfig: { username: "elastic" },
			}),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": undefined,
			    "headers": {
			      "Authorization": "Basic ZWxhc3RpYzpww6Rzc3dvcmQ=",
			    },
			    "method": undefined,
			    "url": "https://es.example.com:9200/_cluster/health",
			  },
			]
		`);
		expect(
			(
				await runTest("elasticsearch", {
					endpoint: "https://es.example.com",
					apiKey: "api-key",
				})
			)[0]?.headers,
		).toEqual({ Authorization: "ApiKey api-key" });
		expect(
			(
				await runTest("elasticsearch", { endpoint: "https://es.example.com" })
			)[0]?.headers,
		).toEqual({});
		expect(await failure("elasticsearch", {})).toBe(
			"Elasticsearch/OpenSearch endpoint is required",
		);
		expect(
			await failure("elasticsearch", {
				endpoint: "es.example.com",
				extraConfig: { username: "elastic" },
			}),
		).toBe(
			"A Password / API Key is required when Username is set (leave both blank for no auth).",
		);
		expect(
			await failure(
				"elasticsearch",
				{ endpoint: "es.example.com" },
				{ status: 503 },
			),
		).toBe("Elasticsearch/OpenSearch health check failed with status 503");
	});

	test("Splunk checks the collector's health and writes a metric", async () => {
		const fields = {
			endpoint: "splunk.example.com:8088/",
			apiKey: "hec-token",
			extraConfig: { metricsIndex: " panara_metrics " },
		};
		const ok = { status: 200, body: '{"text":"Success","code":0}' };
		expect(
			await runTest("splunk_hec", fields, { status: 200 }, ok),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": undefined,
			    "headers": {
			      "Authorization": "Splunk hec-token",
			    },
			    "method": undefined,
			    "url": "https://splunk.example.com:8088/services/collector/health",
			  },
			  {
			    "body": "{"time":1767323045,"event":"metric","source":"panara-cloud","index":"panara_metrics","fields":{"metric_name":"panara-cloud.test","_value":1}}",
			    "headers": {
			      "Authorization": "Splunk hec-token",
			      "Content-Type": "application/json",
			    },
			    "method": "POST",
			    "url": "https://splunk.example.com:8088/services/collector",
			  },
			]
		`);
		expect(
			(await runTest("splunk_hec", { ...fields, signals: ["logs"] })).length,
		).toBe(1);
		// An answer that is not JSON passes when the status is a success.
		expect(
			(
				await runTest(
					"splunk_hec",
					{ ...fields, signals: ["metrics"] },
					{ status: 200, body: "ok" },
				)
			).length,
		).toBe(1);

		const metrics = { ...fields, signals: ["metrics"] as TelemetrySignal[] };
		expect(await failure("splunk_hec", { endpoint: "s.example.com" })).toBe(
			"Splunk endpoint and HEC token are required",
		);
		expect(await failure("splunk_hec", { apiKey: "t" })).toBe(
			"Splunk endpoint and HEC token are required",
		);
		expect(await failure("splunk_hec", fields, { status: 400 })).toBe(
			"Splunk HEC health check failed with status 400",
		);
		expect(await failure("splunk_hec", { ...metrics, extraConfig: {} })).toBe(
			"Splunk metrics index is required",
		);
		expect(await failure("splunk_hec", metrics, { status: 401 })).toBe(
			"Splunk rejected the HEC token (status 401)",
		);
		expect(await failure("splunk_hec", metrics, { status: 403 })).toBe(
			"Splunk rejected the HEC token (status 403)",
		);
		expect(
			await failure("splunk_hec", metrics, {
				status: 400,
				body: '{"text":"Incorrect index","code":7}',
			}),
		).toBe('The HEC token can\'t write to the metrics index "panara_metrics"');
		expect(
			await failure("splunk_hec", metrics, {
				status: 200,
				body: '{"text":"Invalid data format","code":6}',
			}),
		).toBe("Splunk metric test failed with status 200: Invalid data format");
		expect(
			await failure("splunk_hec", metrics, { status: 200, body: '{"code":5}' }),
		).toBe("Splunk metric test failed with status 200");
		expect(
			await failure("splunk_hec", metrics, { status: 500, body: "down" }),
		).toBe("Splunk metric test failed with status 500");
	});

	test("InfluxDB writes one point", async () => {
		const fields = {
			endpoint: "influx.example.com:8086/",
			apiKey: "influx-token",
			extraConfig: { org: " acme & co ", bucket: " servers/1 " },
		};
		expect(await runTest("influxdb", fields)).toMatchInlineSnapshot(`
			[
			  {
			    "body": "panara_cloud_test,panara_cloud_test=true value=1 1767323045",
			    "headers": {
			      "Authorization": "Token influx-token",
			      "Content-Type": "text/plain; charset=utf-8",
			    },
			    "method": "POST",
			    "url": "https://influx.example.com:8086/api/v2/write?org=acme+%26+co&bucket=servers%2F1&precision=s",
			  },
			]
		`);
		for (const missing of [
			{ ...fields, endpoint: null },
			{ ...fields, apiKey: null },
			{ ...fields, extraConfig: { org: "acme" } },
			{ ...fields, extraConfig: { bucket: "servers" } },
		]) {
			expect(await failure("influxdb", missing)).toBe(
				"InfluxDB URL, organization, bucket and token are required",
			);
		}
		expect(await failure("influxdb", fields, { status: 401 })).toBe(
			"InfluxDB rejected the token (status 401)",
		);
		expect(await failure("influxdb", fields, { status: 403 })).toBe(
			"InfluxDB rejected the token (status 403)",
		);
		expect(await failure("influxdb", fields, { status: 404 })).toBe(
			"InfluxDB organization or bucket not found (status 404)",
		);
		expect(await failure("influxdb", fields, { status: 422 })).toBe(
			"InfluxDB write test failed with status 422",
		);
	});

	test("Prometheus remote write posts an empty body and reads the status", async () => {
		expect(
			await runTest("prometheus_remote_write", {
				endpoint: "http://prom.example.com:9090/api/v1/write?x=1",
				apiKey: "password",
				extraConfig: { username: " 5678 ", tenantId: " tenant-b " },
			}),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": undefined,
			    "headers": {
			      "Authorization": "Basic NTY3ODpwYXNzd29yZA==",
			      "Content-Encoding": "snappy",
			      "Content-Type": "application/x-protobuf",
			      "X-Prometheus-Remote-Write-Version": "0.1.0",
			      "X-Scope-OrgID": "tenant-b",
			    },
			    "method": "POST",
			    "url": "http://prom.example.com:9090/api/v1/write?x=1",
			  },
			]
		`);
		expect(
			(
				await runTest("prometheus_remote_write", {
					endpoint: "https://prom.example.com",
					apiKey: "token",
				})
			)[0],
		).toMatchInlineSnapshot(`
			{
			  "body": undefined,
			  "headers": {
			    "Authorization": "Bearer token",
			    "Content-Encoding": "snappy",
			    "Content-Type": "application/x-protobuf",
			    "X-Prometheus-Remote-Write-Version": "0.1.0",
			  },
			  "method": "POST",
			  "url": "https://prom.example.com/",
			}
		`);
		const fields = { endpoint: "https://prom.example.com/push" };
		expect(
			(await runTest("prometheus_remote_write", fields, { status: 400 }))
				.length,
		).toBe(1);
		for (const endpoint of [null, "prom.example.com/push", "ftp://prom/push"]) {
			expect(await failure("prometheus_remote_write", { endpoint })).toBe(
				"Remote write URL must be a valid http(s) URL",
			);
		}
		expect(
			await failure("prometheus_remote_write", fields, { status: 401 }),
		).toBe("Remote write endpoint rejected the credentials (status 401)");
		expect(
			await failure("prometheus_remote_write", fields, { status: 403 }),
		).toBe("Remote write endpoint rejected the credentials (status 403)");
		expect(
			await failure("prometheus_remote_write", fields, { status: 404 }),
		).toBe(
			"Remote write endpoint not found at this URL (status 404). Check the path",
		);
		expect(
			await failure("prometheus_remote_write", fields, { status: 405 }),
		).toBe(
			"Remote write endpoint not found at this URL (status 405). Check the path",
		);
		expect(
			await failure("prometheus_remote_write", fields, { status: 500 }),
		).toBe("Remote write test failed with status 500");
	});

	test("New Relic sends one gauge to the region's metric API", async () => {
		expect(
			await runTest("new_relic", {
				apiKey: "license",
				extraConfig: { region: " EU " },
			}),
		).toMatchInlineSnapshot(`
			[
			  {
			    "body": "[{"metrics":[{"name":"panara-cloud.test","type":"gauge","value":1,"timestamp":1767323045,"attributes":{"panara_cloud_test":"true"}}]}]",
			    "headers": {
			      "Api-Key": "license",
			      "Content-Type": "application/json",
			    },
			    "method": "POST",
			    "url": "https://metric-api.eu.newrelic.com/metric/v1",
			  },
			]
		`);
		expect((await runTest("new_relic", { apiKey: "license" }))[0]?.url).toBe(
			"https://metric-api.newrelic.com/metric/v1",
		);
		expect(await failure("new_relic", {})).toBe(
			"New Relic license key is required",
		);
		expect(
			await failure("new_relic", {
				apiKey: "k",
				extraConfig: { region: "mars" },
			}),
		).toBe('New Relic region must be "us" or "eu"');
		expect(await failure("new_relic", { apiKey: "k" }, { status: 403 })).toBe(
			"New Relic rejected the license key (status 403)",
		);
		expect(await failure("new_relic", { apiKey: "k" }, { status: 500 })).toBe(
			"New Relic metric test failed with status 500",
		);
	});

	test("CloudWatch has no fetch-based test, and every request passes the host guard", async () => {
		expect(
			getTelemetryProviderAdapter("aws_cloudwatch").testConnection,
		).toBeUndefined();
		const internal: [
			TelemetryProviderType,
			Partial<TelemetryProviderRuntimeConfig>,
		][] = [
			["loki", { endpoint: "http://10.0.0.5:3100" }],
			["betterstack", { endpoint: "http://127.0.0.1", apiKey: "t" }],
			["elasticsearch", { endpoint: "http://elastic.internal:9200" }],
			["splunk_hec", { endpoint: "https://192.168.1.4:8088", apiKey: "t" }],
			[
				"influxdb",
				{
					endpoint: "http://localhost:8086",
					apiKey: "t",
					extraConfig: { org: "o", bucket: "b" },
				},
			],
			["prometheus_remote_write", { endpoint: "http://169.254.169.254/x" }],
		];
		for (const [type, fields] of internal) {
			expect(await failure(type, fields)).toMatch(
				/private or internal network/,
			);
			expect(requests).toEqual([]);
		}
	});
});

describe("provider catalogue and validation", () => {
	test("the form fields the web app renders", () => {
		expect(availableTelemetryTypes()).toMatchInlineSnapshot(`
			[
			  {
			    "credentialFields": [
			      {
			        "helpText": "Base URL of your Loki instance (push API). Loki only takes logs; for Grafana Cloud metrics, add a Prometheus remote write provider with the Prometheus Instance ID.",
			        "key": "endpoint",
			        "label": "Endpoint",
			        "placeholder": "https://loki.example.com",
			        "required": true,
			        "type": "url",
			      },
			      {
			        "helpText": "Leave blank for an unauthenticated Loki. For Grafana Cloud, this is your numeric Instance ID.",
			        "key": "username",
			        "label": "User / Instance ID",
			        "required": false,
			        "type": "text",
			      },
			      {
			        "helpText": "Leave blank for an unauthenticated Loki. For Grafana Cloud, use an API token here.",
			        "key": "apiKey",
			        "label": "Password / API Token",
			        "required": false,
			        "type": "password",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Only if your Loki runs in multi-tenant mode.",
			        "key": "tenantId",
			        "label": "Tenant ID",
			        "required": false,
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://grafana.com/docs/loki/latest/",
			    "label": "Grafana Loki",
			    "signals": [
			      "logs",
			    ],
			    "type": "loki",
			  },
			  {
			    "credentialFields": [
			      {
			        "fullWidth": true,
			        "helpText": "Prometheus: http://host:9090/api/v1/write (start it with --web.enable-remote-write-receiver). Grafana Cloud: the /api/prom/push URL from the Prometheus card. Mimir: http://host:9009/api/v1/push. VictoriaMetrics: http://host:8428/api/v1/write.",
			        "key": "endpoint",
			        "label": "Remote write URL",
			        "placeholder": "http://prometheus.example.com:9090/api/v1/write",
			        "required": true,
			        "type": "url",
			      },
			      {
			        "helpText": "Leave blank if the endpoint needs no auth. Grafana Cloud: the Prometheus Instance ID (not the Loki one).",
			        "key": "username",
			        "label": "Username / Instance ID",
			        "required": false,
			        "type": "text",
			      },
			      {
			        "helpText": "With a username it is sent as basic auth; alone, as a bearer token. Grafana Cloud: an Access Policy token with metrics:write.",
			        "key": "apiKey",
			        "label": "Password / Token",
			        "required": false,
			        "type": "password",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Only for multi-tenant Mimir/Cortex (X-Scope-OrgID header).",
			        "key": "tenantId",
			        "label": "Tenant ID",
			        "required": false,
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://vector.dev/docs/reference/configuration/sinks/prometheus_remote_write/",
			    "label": "Prometheus remote write",
			    "signals": [
			      "metrics",
			    ],
			    "type": "prometheus_remote_write",
			  },
			  {
			    "credentialFields": [
			      {
			        "fullWidth": true,
			        "helpText": "An INGEST - LICENSE key. Testing the connection sends a real data point.",
			        "key": "apiKey",
			        "label": "License key",
			        "required": true,
			        "type": "password",
			      },
			      {
			        "helpText": "The numeric account ID.",
			        "key": "accountId",
			        "label": "Account ID",
			        "placeholder": "1234567",
			        "required": true,
			        "type": "text",
			      },
			      {
			        "helpText": "us (default) or eu.",
			        "key": "region",
			        "label": "Region",
			        "placeholder": "us",
			        "required": false,
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://docs.newrelic.com/docs/data-apis/ingest-apis/metric-api/introduction-metric-api/",
			    "label": "New Relic",
			    "signals": [
			      "metrics",
			    ],
			    "type": "new_relic",
			  },
			  {
			    "credentialFields": [
			      {
			        "fullWidth": true,
			        "helpText": "http://host:8086 or your InfluxDB Cloud URL.",
			        "key": "endpoint",
			        "label": "URL",
			        "placeholder": "http://influxdb.example.com:8086",
			        "required": true,
			        "type": "url",
			      },
			      {
			        "helpText": "InfluxDB 3 ignores it but the API requires it.",
			        "key": "org",
			        "label": "Organization",
			        "required": true,
			        "type": "text",
			      },
			      {
			        "helpText": "Bucket (2.x) or database (3.x).",
			        "key": "bucket",
			        "label": "Bucket",
			        "required": true,
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "A token with write access to the bucket. Testing the connection writes a real data point.",
			        "key": "apiKey",
			        "label": "API token",
			        "required": true,
			        "type": "password",
			      },
			    ],
			    "docsUrl": "https://vector.dev/docs/reference/configuration/sinks/influxdb_metrics/",
			    "label": "InfluxDB",
			    "signals": [
			      "metrics",
			    ],
			    "type": "influxdb",
			  },
			  {
			    "credentialFields": [
			      {
			        "fullWidth": true,
			        "key": "apiKey",
			        "label": "API Key",
			        "required": true,
			        "type": "password",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "E.g. datadoghq.com (US1) or datadoghq.eu (EU).",
			        "key": "site",
			        "label": "Site",
			        "placeholder": "datadoghq.com",
			        "required": false,
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://docs.datadoghq.com/logs/",
			    "label": "Datadog",
			    "signals": [
			      "logs",
			      "metrics",
			    ],
			    "type": "datadog",
			  },
			  {
			    "credentialFields": [
			      {
			        "key": "apiKey",
			        "label": "Access Key ID",
			        "required": true,
			        "type": "text",
			      },
			      {
			        "key": "apiSecret",
			        "label": "Secret Access Key",
			        "required": true,
			        "type": "password",
			      },
			      {
			        "key": "region",
			        "label": "Region",
			        "placeholder": "us-east-1",
			        "required": true,
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Created automatically on first write if it doesn't exist.",
			        "key": "logGroup",
			        "label": "Log Group Name",
			        "placeholder": "/panara-cloud/logs",
			        "required": true,
			        "signal": "logs",
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Vector event template. Defaults to one stream per container name if left blank.",
			        "key": "logStream",
			        "label": "Log Stream Name Template",
			        "placeholder": "{{ container_name }}",
			        "required": false,
			        "signal": "logs",
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "E.g. Panara Cloud. Cannot start with AWS/. The IAM user needs cloudwatch:PutMetricData; testing the connection writes a real data point.",
			        "key": "metricsNamespace",
			        "label": "Metrics namespace",
			        "placeholder": "Panara Cloud",
			        "required": true,
			        "signal": "metrics",
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/WhatIsCloudWatchLogs.html",
			    "label": "AWS CloudWatch",
			    "signals": [
			      "logs",
			      "metrics",
			    ],
			    "type": "aws_cloudwatch",
			  },
			  {
			    "credentialFields": [
			      {
			        "helpText": "Base URL of your Splunk instance, including the HEC port.",
			        "key": "endpoint",
			        "label": "Endpoint",
			        "placeholder": "https://splunk.example.com:8088",
			        "required": true,
			        "type": "url",
			      },
			      {
			        "key": "apiKey",
			        "label": "HEC Token",
			        "required": true,
			        "type": "password",
			      },
			      {
			        "key": "index",
			        "label": "Index",
			        "required": false,
			        "signal": "logs",
			        "type": "text",
			      },
			      {
			        "key": "sourcetype",
			        "label": "Source Type",
			        "placeholder": "httpevent",
			        "required": false,
			        "signal": "logs",
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "An index of type Metrics the token can write to (Allowed Indexes). If the token can't, create a second Splunk provider for metrics with another token. Testing the connection writes a real data point.",
			        "key": "metricsIndex",
			        "label": "Metrics index",
			        "placeholder": "panara_cloud_metrics",
			        "required": true,
			        "signal": "metrics",
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://vector.dev/docs/reference/configuration/sinks/splunk_hec_logs/",
			    "label": "Splunk HTTP Event Collector",
			    "signals": [
			      "logs",
			      "metrics",
			    ],
			    "type": "splunk_hec",
			  },
			  {
			    "credentialFields": [
			      {
			        "key": "endpoint",
			        "label": "Endpoint",
			        "placeholder": "https://elasticsearch.example.com:9200",
			        "required": true,
			        "type": "url",
			      },
			      {
			        "helpText": "Leave blank to use an API key instead of basic auth.",
			        "key": "username",
			        "label": "Username",
			        "required": false,
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Password for Username, or an API key alone. Leave both blank for no auth.",
			        "key": "apiKey",
			        "label": "Password / API Key",
			        "required": false,
			        "type": "password",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Defaults to vector-%Y.%m.%d, a daily index.",
			        "key": "index",
			        "label": "Index",
			        "placeholder": "vector-%Y.%m.%d",
			        "required": false,
			        "signal": "logs",
			        "type": "text",
			      },
			      {
			        "fullWidth": true,
			        "helpText": "Defaults to panara-cloud-metrics-%Y.%m.%d, a daily index. Keep it separate from the logs index.",
			        "key": "metricsIndex",
			        "label": "Metrics index",
			        "placeholder": "panara-cloud-metrics-%Y.%m.%d",
			        "required": false,
			        "signal": "metrics",
			        "type": "text",
			      },
			    ],
			    "docsUrl": "https://vector.dev/docs/reference/configuration/sinks/elasticsearch/",
			    "label": "Elasticsearch / OpenSearch",
			    "signals": [
			      "logs",
			      "metrics",
			    ],
			    "type": "elasticsearch",
			  },
			  {
			    "credentialFields": [
			      {
			        "fullWidth": true,
			        "helpText": "Bearer token from your Better Stack source. Testing the connection sends a real test log and/or metric to your account. Not every source accepts metrics; if yours does not, create a second provider for metrics with a source that does.",
			        "key": "apiKey",
			        "label": "Source Token",
			        "required": true,
			        "type": "password",
			      },
			      {
			        "helpText": "Shown next to the Source Token when you create the source. Paste it as-is, no https:// needed.",
			        "key": "endpoint",
			        "label": "Ingesting Host",
			        "placeholder": "in.logs.betterstack.com",
			        "required": true,
			        "type": "url",
			      },
			    ],
			    "docsUrl": "https://betterstack.com/docs/logs/vector/",
			    "label": "Better Stack",
			    "signals": [
			      "logs",
			      "metrics",
			    ],
			    "type": "betterstack",
			  },
			]
		`);
	});

	test("signals", () => {
		expect(sortSignals(["metrics", "logs"])).toEqual(["logs", "metrics"]);
		expect(sortSignals(["metrics"])).toEqual(["metrics"]);
		expect(() =>
			assertSignalsSupported("datadog", ["logs", "metrics"]),
		).not.toThrow();
		expect(() => assertSignalsSupported("loki", [])).toThrow(
			"Select at least one signal",
		);
		expect(() => assertSignalsSupported("datadog", ["logs", "logs"])).toThrow(
			"A signal can only be selected once",
		);
		expect(() => assertSignalsSupported("influxdb", ["logs"])).toThrow(
			"InfluxDB cannot send logs",
		);
		expect(() =>
			assertSignalsSupported("loki", ["metrics", "nope" as never]),
		).toThrow("Grafana Loki cannot send metrics, nope");
	});

	test("required fields follow the selected signals", () => {
		const message = (
			type: TelemetryProviderType,
			signals: TelemetrySignal[],
			values: Parameters<typeof assertRequiredCredentialFields>[2],
		) => {
			try {
				assertRequiredCredentialFields(type, signals, values);
			} catch (error) {
				expect(error).toBeInstanceOf(ConvexError);
				return (error as ConvexError<string>).data;
			}
			return null;
		};
		expect(
			message("loki", ["logs"], { endpoint: "https://l.example.com" }),
		).toBe(null);
		expect(message("loki", ["logs"], { endpoint: "l.example .com" })).toBe(
			"Endpoint cannot contain whitespace",
		);
		expect(message("loki", ["logs"], {})).toBe(
			"Missing required field(s) for Grafana Loki: Endpoint",
		);
		expect(message("aws_cloudwatch", ["logs", "metrics"], {})).toBe(
			"Missing required field(s) for AWS CloudWatch: Access Key ID, Secret Access Key, Region, Log Group Name, Metrics namespace",
		);
		expect(
			message("aws_cloudwatch", ["logs"], {
				apiKey: "a",
				apiSecret: "",
				extraConfig: { region: null, logGroup: "/g" },
			}),
		).toBe(
			"Missing required field(s) for AWS CloudWatch: Secret Access Key, Region",
		);
		// A stored credential wins over a field of the same name in extraConfig.
		expect(
			message("datadog", ["logs"], { extraConfig: { apiKey: "stray" } }),
		).toBe("Missing required field(s) for Datadog: API Key");
		const aws = {
			apiKey: "a",
			apiSecret: "s",
			extraConfig: { region: "r", logGroup: "/g", metricsNamespace: "AWS/EC2" },
		};
		expect(message("aws_cloudwatch", ["logs"], aws)).toBe(null);
		expect(message("aws_cloudwatch", ["metrics"], aws)).toBe(
			"The metrics namespace cannot start with AWS/",
		);
		expect(
			message("splunk_hec", ["metrics"], {
				endpoint: "https://s.example.com",
				apiKey: "t",
			}),
		).toBe(
			"Missing required field(s) for Splunk HTTP Event Collector: Metrics index",
		);
		expect(
			message("elasticsearch", ["logs"], {
				endpoint: "https://es.example.com",
				extraConfig: { username: "elastic" },
			}),
		).toBe(
			"A Password / API Key is required when Username is set (leave both blank for no auth).",
		);
		expect(
			message("prometheus_remote_write", ["metrics"], {
				endpoint: "prom.example.com/push",
			}),
		).toBe("Remote write URL must be a valid http(s) URL");
		expect(
			message("new_relic", ["metrics"], {
				apiKey: "k",
				extraConfig: { accountId: "1", region: "apac" },
			}),
		).toBe('New Relic region must be "us" or "eu"');
	});

	test("small helpers", () => {
		expect(stringValue("  a b  ")).toBe("a b");
		expect(stringValue(7)).toBe("");
		expect(stringValue(undefined)).toBe("");
		expect(vrlString('a"b\\c\u0000\u001f\u007f\né')).toBe('"a\\"b\\\\cé"');
		expect(
			resolveCloudwatchNamespace(
				config({ extraConfig: { metricsNamespace: " Panara Cloud " } }),
			),
		).toBe("Panara Cloud");
		expect(resolveCloudwatchNamespace(config())).toBe("");
		expect(() =>
			resolveCloudwatchNamespace(
				config({ extraConfig: { metricsNamespace: " AWS/EC2" } }),
			),
		).toThrow("The metrics namespace cannot start with AWS/");
	});
});
