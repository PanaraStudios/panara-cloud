import { describe, expect, test } from "vitest";
import {
	buildMetricsScopeTransformSource,
	buildVectorConfigYaml,
	collectSecretValues,
	type VectorProvider,
} from "./lib/vectorConfig";

const provider = (
	id: string,
	providerType: VectorProvider["providerType"],
	fields: Partial<VectorProvider> = {},
): VectorProvider => ({
	telemetryProviderId: id,
	name: `${providerType} ${id}`,
	providerType,
	signals: ["logs", "metrics"],
	endpoint: null,
	apiKey: null,
	apiSecret: null,
	extraConfig: null,
	...fields,
});

const full = {
	loki: provider("loki1", "loki", {
		endpoint: "loki.example.com/",
		apiKey: "loki-token",
		extraConfig: { username: "1234", tenantId: "tenant-a" },
	}),
	datadog: provider("dd1", "datadog", {
		apiKey: "dd-key",
		extraConfig: { site: " https://datadoghq.eu// " },
	}),
	betterstack: provider("bs1", "betterstack", {
		endpoint: "in.logs.example.com/",
		apiKey: "bs-token",
	}),
	elasticsearch: provider("es1", "elasticsearch", {
		endpoint: "https://es.example.com:9200",
		apiKey: "es-password",
		extraConfig: {
			username: "elastic",
			index: "logs-%Y.%m.%d",
			metricsIndex: "metrics-%Y.%m.%d",
		},
	}),
	splunk: provider("sp1", "splunk_hec", {
		endpoint: "splunk.example.com:8088",
		apiKey: "hec-token",
		extraConfig: {
			index: "main",
			sourcetype: "httpevent",
			metricsIndex: " panara_metrics ",
		},
	}),
	influxdb: provider("in1", "influxdb", {
		endpoint: "http://influx.example.com:8086",
		apiKey: "influx-token",
		extraConfig: { org: " acme ", bucket: " servers " },
	}),
	cloudwatch: provider("cw1", "aws_cloudwatch", {
		apiKey: "AKIAEXAMPLE",
		apiSecret: "aws-secret",
		extraConfig: {
			region: " eu-west-1 ",
			logGroup: "/panara-cloud/logs",
			logStream: "{{ host }}",
			metricsNamespace: ' Panara "Cloud" ',
		},
	}),
	prometheus: provider("pr1", "prometheus_remote_write", {
		endpoint: "http://prom.example.com:9090/api/v1/write",
		apiKey: "prom-password",
		extraConfig: { username: " 5678 ", tenantId: " tenant-b " },
	}),
	newRelic: provider("nr1", "new_relic", {
		apiKey: "nr-license",
		extraConfig: { accountId: " 1234567 ", region: " EU " },
	}),
};

const bare = {
	loki: provider("loki2", "loki", { endpoint: "http://loki.example.com" }),
	datadog: provider("dd2", "datadog", { apiKey: "dd-key" }),
	betterstack: provider("bs2", "betterstack"),
	elasticKey: provider("es2", "elasticsearch", {
		endpoint: "es.example.com",
		apiKey: "es-api-key",
	}),
	elasticOpen: provider("es3", "elasticsearch", {
		endpoint: "es.example.com",
		extraConfig: { username: "", index: "", metricsIndex: "" },
	}),
	splunk: provider("sp2", "splunk_hec", { extraConfig: { index: "" } }),
	influxdb: provider("in2", "influxdb"),
	cloudwatch: provider("cw2", "aws_cloudwatch", {
		extraConfig: { logStream: "", logGroup: 7 },
	}),
	prometheusToken: provider("pr2", "prometheus_remote_write", {
		endpoint: "prom.example.com/push",
		apiKey: "prom-token",
	}),
	prometheusOpen: provider("pr3", "prometheus_remote_write", {
		extraConfig: { username: "ignored-without-a-password" },
	}),
	newRelic: provider("nr2", "new_relic", { extraConfig: { accountId: 42 } }),
	lokiUserOnly: provider("loki3", "loki", {
		apiKey: "loki-token",
		extraConfig: { username: 99, tenantId: "" },
	}),
};

describe("vector config text", () => {
	test("every provider, fully configured, on the panel host", () => {
		const { yaml, skipped } = buildVectorConfigYaml({
			logProviders: [
				full.loki,
				full.datadog,
				full.betterstack,
				full.elasticsearch,
				full.splunk,
				full.cloudwatch,
			],
			metricsProviders: [
				full.datadog,
				full.betterstack,
				full.elasticsearch,
				full.splunk,
				full.influxdb,
				full.cloudwatch,
				full.prometheus,
				full.newRelic,
			],
			organizationId: 'org"1',
			serverName: "Panara Cloud Server (local)",
		});
		expect(skipped).toEqual([]);
		expect(yaml).toMatchInlineSnapshot(`
			"data_dir: /var/lib/vector
			sources:
			  docker_logs_source:
			    type: docker_logs
			    docker_host: unix:///var/run/docker.sock
			  host_metrics_source:
			    type: host_metrics
			    scrape_interval_secs: 30
			    collectors:
			      - cpu
			      - memory
			      - disk
			      - filesystem
			      - network
			      - load
			      - host
			    filesystem:
			      filesystems:
			        excludes:
			          - overlay
			          - tmpfs
			          - squashfs
			          - devtmpfs
			          - nsfs
			          - proc
			          - sysfs
			          - devpts
			          - cgroup
			          - cgroup2
			          - mqueue
			          - hugetlbfs
			          - binfmt_misc
			          - debugfs
			          - tracefs
			          - securityfs
			          - pstore
			          - bpf
			          - configfs
			          - fusectl
			          - autofs
			          - efivarfs
			          - selinuxfs
			          - rpc_pipefs
			          - ramfs
			          - rootfs
			          - fuse.lxcfs
			    network:
			      devices:
			        excludes:
			          - veth*
			          - br-*
			          - docker*
			  cadvisor_source:
			    type: prometheus_scrape
			    endpoints:
			      - http://127.0.0.1:4510/metrics
			    scrape_interval_secs: 30
			    scrape_timeout_secs: 10
			transforms:
			  panara_cloud_scope:
			    type: remap
			    inputs:
			      - docker_logs_source
			    source: |-
			      .panara_cloud_server = "Panara Cloud Server (local)"
			      .panara_cloud_organization = .label."panara-cloud.organization.id" || ""
			      .panara_cloud_project = .label."panara-cloud.project" || ""
			      .panara_cloud_project_id = .label."panara-cloud.project.id" || ""
			      .panara_cloud_environment = .label."panara-cloud.environment" || ""
			      .panara_cloud_environment_id = .label."panara-cloud.environment.id" || ""
			      .panara_cloud_application = .label."panara-cloud.application" || ""
			      .panara_cloud_application_id = .label."panara-cloud.application.id" || ""
			      .panara_cloud_service = .label."panara-cloud.service" || ""
			  panara_cloud_scope_local_only:
			    type: filter
			    inputs:
			      - panara_cloud_scope
			    condition: .panara_cloud_organization == "org\\"1"
			  panara_cloud_metrics_scope:
			    type: remap
			    inputs:
			      - host_metrics_source
			      - cadvisor_source
			    drop_on_abort: true
			    source: >-
			      if .namespace != "host" && !starts_with(string!(.name), "container_") {
			      abort }

			      .tags.panara_cloud_server = "Panara Cloud Server (local)"

			      value = del(.tags.container_label_panara_cloud_organization_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_organization =
			      value }

			      value = del(.tags.container_label_panara_cloud_project)

			      if is_string(value) && value != "" { .tags.panara_cloud_project = value }

			      value = del(.tags.container_label_panara_cloud_project_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_project_id = value
			      }

			      value = del(.tags.container_label_panara_cloud_environment)

			      if is_string(value) && value != "" { .tags.panara_cloud_environment =
			      value }

			      value = del(.tags.container_label_panara_cloud_environment_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_environment_id =
			      value }

			      value = del(.tags.container_label_panara_cloud_application)

			      if is_string(value) && value != "" { .tags.panara_cloud_application =
			      value }

			      value = del(.tags.container_label_panara_cloud_application_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_application_id =
			      value }

			      value = del(.tags.container_label_panara_cloud_service)

			      if is_string(value) && value != "" { .tags.panara_cloud_service = value }

			      del(.tags.id)
			  panara_cloud_metrics_scope_local_only:
			    type: filter
			    inputs:
			      - panara_cloud_metrics_scope
			    condition: .namespace == "host" || .tags.panara_cloud_organization == "org\\"1"
			  transform_dd1:
			    type: remap
			    inputs:
			      - panara_cloud_scope_local_only
			    source: >-
			      tags = []

			      if .panara_cloud_project != "" { tags = push(tags, "panara_cloud_project:"
			      + replace(to_string!(.panara_cloud_project), ",", "_")) }

			      if .panara_cloud_environment != "" { tags = push(tags,
			      "panara_cloud_environment:" +
			      replace(to_string!(.panara_cloud_environment), ",", "_")) }

			      if .panara_cloud_application != "" { tags = push(tags,
			      "panara_cloud_application:" +
			      replace(to_string!(.panara_cloud_application), ",", "_")) }

			      if .panara_cloud_organization != "" { tags = push(tags,
			      "panara_cloud_organization:" +
			      replace(to_string!(.panara_cloud_organization), ",", "_")) }

			      if .panara_cloud_server != "" { tags = push(tags, "panara_cloud_server:" +
			      replace(to_string!(.panara_cloud_server), ",", "_")) }

			      .ddtags = join!(tags, ",")
			  transform_bs1:
			    type: remap
			    inputs:
			      - panara_cloud_scope_local_only
			    source: .dt = del(.timestamp)
			  transform_es1:
			    type: remap
			    inputs:
			      - panara_cloud_scope_local_only
			    source: if exists(.label) { .label = encode_json(.label) }
			  transform_cw1_metrics:
			    type: remap
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    drop_on_abort: true
			    source: |-
			      if !includes(["cpu_seconds_total","memory_used_bytes","memory_total_bytes","filesystem_used_bytes","filesystem_total_bytes","network_receive_bytes_total","network_transmit_bytes_total","load1","load5","load15","container_cpu_usage_seconds_total","container_memory_usage_bytes","container_network_receive_bytes_total","container_network_transmit_bytes_total"], .name) { abort }
			      .namespace = "Panara \\"Cloud\\""
			sinks:
			  sink_loki1:
			    type: loki
			    inputs:
			      - panara_cloud_scope_local_only
			    endpoint: https://loki.example.com/
			    encoding:
			      codec: json
			    labels:
			      panara_cloud_project: "{{ panara_cloud_project }}"
			      panara_cloud_environment: "{{ panara_cloud_environment }}"
			      panara_cloud_application: "{{ panara_cloud_application }}"
			      panara_cloud_organization: "{{ panara_cloud_organization }}"
			      panara_cloud_server: "{{ panara_cloud_server }}"
			    tenant_id: tenant-a
			    auth:
			      strategy: basic
			      user: "1234"
			      password: loki-token
			    buffer: &a1
			      type: disk
			      max_size: 268435488
			      when_full: block
			  sink_dd1:
			    type: datadog_logs
			    inputs:
			      - transform_dd1
			    default_api_key: dd-key
			    site: datadoghq.eu
			    buffer: *a1
			  sink_bs1:
			    type: http
			    inputs:
			      - transform_bs1
			    method: post
			    uri: https://in.logs.example.com/
			    encoding:
			      codec: json
			    compression: gzip
			    auth:
			      strategy: bearer
			      token: bs-token
			    buffer: *a1
			  sink_es1:
			    type: elasticsearch
			    inputs:
			      - transform_es1
			    endpoints:
			      - https://es.example.com:9200
			    api_version: v8
			    auth:
			      strategy: basic
			      user: elastic
			      password: es-password
			    buffer: *a1
			    bulk:
			      index: logs-%Y.%m.%d
			  sink_sp1:
			    type: splunk_hec_logs
			    inputs:
			      - panara_cloud_scope_local_only
			    endpoint: https://splunk.example.com:8088
			    default_token: hec-token
			    encoding:
			      codec: json
			    index: main
			    sourcetype: httpevent
			    buffer: *a1
			  sink_cw1:
			    type: aws_cloudwatch_logs
			    inputs:
			      - panara_cloud_scope_local_only
			    group_name: /panara-cloud/logs
			    stream_name: "{{ host }}"
			    region: eu-west-1
			    encoding:
			      codec: json
			    auth:
			      access_key_id: AKIAEXAMPLE
			      secret_access_key: aws-secret
			    buffer: *a1
			  sink_dd1_metrics:
			    type: datadog_metrics
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    default_api_key: dd-key
			    site: datadoghq.eu
			    buffer: *a1
			  sink_bs1_metrics:
			    type: http
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    method: post
			    uri: https://in.logs.example.com/metrics
			    encoding:
			      codec: json
			    compression: gzip
			    auth:
			      strategy: bearer
			      token: bs-token
			    buffer: *a1
			  sink_es1_metrics:
			    type: elasticsearch
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    endpoints:
			      - https://es.example.com:9200
			    api_version: v8
			    auth:
			      strategy: basic
			      user: elastic
			      password: es-password
			    buffer: *a1
			    bulk:
			      index: metrics-%Y.%m.%d
			  sink_sp1_metrics:
			    type: splunk_hec_metrics
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    endpoint: https://splunk.example.com:8088
			    default_token: hec-token
			    index: panara_metrics
			    source: panara-cloud
			    sourcetype: panara-cloud:metrics
			    buffer: *a1
			  sink_in1_metrics:
			    type: influxdb_metrics
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    endpoint: http://influx.example.com:8086
			    org: acme
			    bucket: servers
			    token: influx-token
			    default_namespace: panara-cloud
			    version: "2"
			    buffer: *a1
			  sink_cw1_metrics:
			    type: aws_cloudwatch_metrics
			    inputs:
			      - transform_cw1_metrics
			    default_namespace: Panara "Cloud"
			    region: eu-west-1
			    auth:
			      access_key_id: AKIAEXAMPLE
			      secret_access_key: aws-secret
			    buffer: *a1
			  sink_pr1_metrics:
			    type: prometheus_remote_write
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    endpoint: http://prom.example.com:9090/api/v1/write
			    healthcheck:
			      enabled: false
			    tenant_id: tenant-b
			    auth:
			      strategy: basic
			      user: "5678"
			      password: prom-password
			    buffer: *a1
			  sink_nr1_metrics:
			    type: new_relic
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    api: metrics
			    license_key: nr-license
			    account_id: "1234567"
			    region: eu
			    buffer: *a1
			"
		`);
	});

	test("optional fields left blank, on a remote server", () => {
		const { yaml, skipped } = buildVectorConfigYaml({
			logProviders: [
				bare.loki,
				bare.lokiUserOnly,
				bare.datadog,
				bare.betterstack,
				bare.elasticKey,
				bare.elasticOpen,
				bare.splunk,
				bare.cloudwatch,
			],
			metricsProviders: [
				bare.datadog,
				bare.betterstack,
				bare.elasticKey,
				bare.elasticOpen,
				bare.splunk,
				bare.influxdb,
				bare.cloudwatch,
				bare.prometheusToken,
				bare.prometheusOpen,
				bare.newRelic,
			],
			serverName: 'web\u0000-"1"\n\u007f\\ $HOME é',
		});
		expect(skipped).toEqual([]);
		expect(yaml).toMatchInlineSnapshot(`
			"data_dir: /var/lib/vector
			sources:
			  docker_logs_source:
			    type: docker_logs
			    docker_host: unix:///var/run/docker.sock
			  host_metrics_source:
			    type: host_metrics
			    scrape_interval_secs: 30
			    collectors:
			      - cpu
			      - memory
			      - disk
			      - filesystem
			      - network
			      - load
			      - host
			    filesystem:
			      filesystems:
			        excludes:
			          - overlay
			          - tmpfs
			          - squashfs
			          - devtmpfs
			          - nsfs
			          - proc
			          - sysfs
			          - devpts
			          - cgroup
			          - cgroup2
			          - mqueue
			          - hugetlbfs
			          - binfmt_misc
			          - debugfs
			          - tracefs
			          - securityfs
			          - pstore
			          - bpf
			          - configfs
			          - fusectl
			          - autofs
			          - efivarfs
			          - selinuxfs
			          - rpc_pipefs
			          - ramfs
			          - rootfs
			          - fuse.lxcfs
			    network:
			      devices:
			        excludes:
			          - veth*
			          - br-*
			          - docker*
			  cadvisor_source:
			    type: prometheus_scrape
			    endpoints:
			      - http://127.0.0.1:4510/metrics
			    scrape_interval_secs: 30
			    scrape_timeout_secs: 10
			transforms:
			  panara_cloud_scope:
			    type: remap
			    inputs:
			      - docker_logs_source
			    source: |-
			      .panara_cloud_server = "web-\\"1\\"\\\\ $HOME é"
			      .panara_cloud_organization = .label."panara-cloud.organization.id" || ""
			      .panara_cloud_project = .label."panara-cloud.project" || ""
			      .panara_cloud_project_id = .label."panara-cloud.project.id" || ""
			      .panara_cloud_environment = .label."panara-cloud.environment" || ""
			      .panara_cloud_environment_id = .label."panara-cloud.environment.id" || ""
			      .panara_cloud_application = .label."panara-cloud.application" || ""
			      .panara_cloud_application_id = .label."panara-cloud.application.id" || ""
			      .panara_cloud_service = .label."panara-cloud.service" || ""
			  panara_cloud_metrics_scope:
			    type: remap
			    inputs:
			      - host_metrics_source
			      - cadvisor_source
			    drop_on_abort: true
			    source: >-
			      if .namespace != "host" && !starts_with(string!(.name), "container_") {
			      abort }

			      .tags.panara_cloud_server = "web-\\"1\\"\\\\ $HOME é"

			      value = del(.tags.container_label_panara_cloud_organization_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_organization =
			      value }

			      value = del(.tags.container_label_panara_cloud_project)

			      if is_string(value) && value != "" { .tags.panara_cloud_project = value }

			      value = del(.tags.container_label_panara_cloud_project_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_project_id = value
			      }

			      value = del(.tags.container_label_panara_cloud_environment)

			      if is_string(value) && value != "" { .tags.panara_cloud_environment =
			      value }

			      value = del(.tags.container_label_panara_cloud_environment_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_environment_id =
			      value }

			      value = del(.tags.container_label_panara_cloud_application)

			      if is_string(value) && value != "" { .tags.panara_cloud_application =
			      value }

			      value = del(.tags.container_label_panara_cloud_application_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_application_id =
			      value }

			      value = del(.tags.container_label_panara_cloud_service)

			      if is_string(value) && value != "" { .tags.panara_cloud_service = value }

			      del(.tags.id)
			  transform_dd2:
			    type: remap
			    inputs:
			      - panara_cloud_scope
			    source: >-
			      tags = []

			      if .panara_cloud_project != "" { tags = push(tags, "panara_cloud_project:"
			      + replace(to_string!(.panara_cloud_project), ",", "_")) }

			      if .panara_cloud_environment != "" { tags = push(tags,
			      "panara_cloud_environment:" +
			      replace(to_string!(.panara_cloud_environment), ",", "_")) }

			      if .panara_cloud_application != "" { tags = push(tags,
			      "panara_cloud_application:" +
			      replace(to_string!(.panara_cloud_application), ",", "_")) }

			      if .panara_cloud_organization != "" { tags = push(tags,
			      "panara_cloud_organization:" +
			      replace(to_string!(.panara_cloud_organization), ",", "_")) }

			      if .panara_cloud_server != "" { tags = push(tags, "panara_cloud_server:" +
			      replace(to_string!(.panara_cloud_server), ",", "_")) }

			      .ddtags = join!(tags, ",")
			  transform_bs2:
			    type: remap
			    inputs:
			      - panara_cloud_scope
			    source: .dt = del(.timestamp)
			  transform_es2:
			    type: remap
			    inputs:
			      - panara_cloud_scope
			    source: if exists(.label) { .label = encode_json(.label) }
			  transform_es3:
			    type: remap
			    inputs:
			      - panara_cloud_scope
			    source: if exists(.label) { .label = encode_json(.label) }
			  transform_cw2_metrics:
			    type: remap
			    inputs:
			      - panara_cloud_metrics_scope
			    drop_on_abort: true
			    source: |-
			      if !includes(["cpu_seconds_total","memory_used_bytes","memory_total_bytes","filesystem_used_bytes","filesystem_total_bytes","network_receive_bytes_total","network_transmit_bytes_total","load1","load5","load15","container_cpu_usage_seconds_total","container_memory_usage_bytes","container_network_receive_bytes_total","container_network_transmit_bytes_total"], .name) { abort }
			      .namespace = ""
			sinks:
			  sink_loki2:
			    type: loki
			    inputs:
			      - panara_cloud_scope
			    endpoint: http://loki.example.com
			    encoding:
			      codec: json
			    labels:
			      panara_cloud_project: "{{ panara_cloud_project }}"
			      panara_cloud_environment: "{{ panara_cloud_environment }}"
			      panara_cloud_application: "{{ panara_cloud_application }}"
			      panara_cloud_organization: "{{ panara_cloud_organization }}"
			      panara_cloud_server: "{{ panara_cloud_server }}"
			    buffer: &a1
			      type: disk
			      max_size: 268435488
			      when_full: block
			  sink_loki3:
			    type: loki
			    inputs:
			      - panara_cloud_scope
			    endpoint: ""
			    encoding:
			      codec: json
			    labels:
			      panara_cloud_project: "{{ panara_cloud_project }}"
			      panara_cloud_environment: "{{ panara_cloud_environment }}"
			      panara_cloud_application: "{{ panara_cloud_application }}"
			      panara_cloud_organization: "{{ panara_cloud_organization }}"
			      panara_cloud_server: "{{ panara_cloud_server }}"
			    auth:
			      strategy: basic
			      user: ""
			      password: loki-token
			    buffer: *a1
			  sink_dd2:
			    type: datadog_logs
			    inputs:
			      - transform_dd2
			    default_api_key: dd-key
			    site: datadoghq.com
			    buffer: *a1
			  sink_bs2:
			    type: http
			    inputs:
			      - transform_bs2
			    method: post
			    uri: /
			    encoding:
			      codec: json
			    compression: gzip
			    auth:
			      strategy: bearer
			      token: ""
			    buffer: *a1
			  sink_es2:
			    type: elasticsearch
			    inputs:
			      - transform_es2
			    endpoints:
			      - https://es.example.com
			    api_version: v8
			    request:
			      headers:
			        Authorization: ApiKey es-api-key
			    buffer: *a1
			  sink_es3:
			    type: elasticsearch
			    inputs:
			      - transform_es3
			    endpoints:
			      - https://es.example.com
			    api_version: v8
			    buffer: *a1
			  sink_sp2:
			    type: splunk_hec_logs
			    inputs:
			      - panara_cloud_scope
			    endpoint: ""
			    default_token: ""
			    encoding:
			      codec: json
			    buffer: *a1
			  sink_cw2:
			    type: aws_cloudwatch_logs
			    inputs:
			      - panara_cloud_scope
			    group_name: ""
			    stream_name: "{{ container_name }}"
			    region: ""
			    encoding:
			      codec: json
			    auth:
			      access_key_id: ""
			      secret_access_key: ""
			    buffer: *a1
			  sink_dd2_metrics:
			    type: datadog_metrics
			    inputs:
			      - panara_cloud_metrics_scope
			    default_api_key: dd-key
			    site: datadoghq.com
			    buffer: *a1
			  sink_bs2_metrics:
			    type: http
			    inputs:
			      - panara_cloud_metrics_scope
			    method: post
			    uri: /metrics
			    encoding:
			      codec: json
			    compression: gzip
			    auth:
			      strategy: bearer
			      token: ""
			    buffer: *a1
			  sink_es2_metrics:
			    type: elasticsearch
			    inputs:
			      - panara_cloud_metrics_scope
			    endpoints:
			      - https://es.example.com
			    api_version: v8
			    request:
			      headers:
			        Authorization: ApiKey es-api-key
			    buffer: *a1
			    bulk:
			      index: panara-cloud-metrics-%Y.%m.%d
			  sink_es3_metrics:
			    type: elasticsearch
			    inputs:
			      - panara_cloud_metrics_scope
			    endpoints:
			      - https://es.example.com
			    api_version: v8
			    buffer: *a1
			    bulk:
			      index: panara-cloud-metrics-%Y.%m.%d
			  sink_sp2_metrics:
			    type: splunk_hec_metrics
			    inputs:
			      - panara_cloud_metrics_scope
			    endpoint: ""
			    default_token: ""
			    index: ""
			    source: panara-cloud
			    sourcetype: panara-cloud:metrics
			    buffer: *a1
			  sink_in2_metrics:
			    type: influxdb_metrics
			    inputs:
			      - panara_cloud_metrics_scope
			    endpoint: ""
			    org: ""
			    bucket: ""
			    token: ""
			    default_namespace: panara-cloud
			    version: "2"
			    buffer: *a1
			  sink_cw2_metrics:
			    type: aws_cloudwatch_metrics
			    inputs:
			      - transform_cw2_metrics
			    default_namespace: ""
			    region: ""
			    auth:
			      access_key_id: ""
			      secret_access_key: ""
			    buffer: *a1
			  sink_pr2_metrics:
			    type: prometheus_remote_write
			    inputs:
			      - panara_cloud_metrics_scope
			    endpoint: prom.example.com/push
			    healthcheck:
			      enabled: false
			    auth:
			      strategy: bearer
			      token: prom-token
			    buffer: *a1
			  sink_pr3_metrics:
			    type: prometheus_remote_write
			    inputs:
			      - panara_cloud_metrics_scope
			    endpoint: ""
			    healthcheck:
			      enabled: false
			    buffer: *a1
			  sink_nr2_metrics:
			    type: new_relic
			    inputs:
			      - panara_cloud_metrics_scope
			    api: metrics
			    license_key: ""
			    account_id: ""
			    region: us
			    buffer: *a1
			"
		`);
	});

	test("logs alone need no metrics sources, and the reverse", () => {
		const logsOnly = buildVectorConfigYaml({
			logProviders: [bare.loki],
			metricsProviders: [],
			organizationId: "org1",
			serverName: "s",
		});
		expect(logsOnly.yaml).toMatchInlineSnapshot(`
			"data_dir: /var/lib/vector
			sources:
			  docker_logs_source:
			    type: docker_logs
			    docker_host: unix:///var/run/docker.sock
			transforms:
			  panara_cloud_scope:
			    type: remap
			    inputs:
			      - docker_logs_source
			    source: |-
			      .panara_cloud_server = "s"
			      .panara_cloud_organization = .label."panara-cloud.organization.id" || ""
			      .panara_cloud_project = .label."panara-cloud.project" || ""
			      .panara_cloud_project_id = .label."panara-cloud.project.id" || ""
			      .panara_cloud_environment = .label."panara-cloud.environment" || ""
			      .panara_cloud_environment_id = .label."panara-cloud.environment.id" || ""
			      .panara_cloud_application = .label."panara-cloud.application" || ""
			      .panara_cloud_application_id = .label."panara-cloud.application.id" || ""
			      .panara_cloud_service = .label."panara-cloud.service" || ""
			  panara_cloud_scope_local_only:
			    type: filter
			    inputs:
			      - panara_cloud_scope
			    condition: .panara_cloud_organization == "org1"
			sinks:
			  sink_loki2:
			    type: loki
			    inputs:
			      - panara_cloud_scope_local_only
			    endpoint: http://loki.example.com
			    encoding:
			      codec: json
			    labels:
			      panara_cloud_project: "{{ panara_cloud_project }}"
			      panara_cloud_environment: "{{ panara_cloud_environment }}"
			      panara_cloud_application: "{{ panara_cloud_application }}"
			      panara_cloud_organization: "{{ panara_cloud_organization }}"
			      panara_cloud_server: "{{ panara_cloud_server }}"
			    buffer:
			      type: disk
			      max_size: 268435488
			      when_full: block
			"
		`);
		const metricsOnly = buildVectorConfigYaml({
			logProviders: [],
			metricsProviders: [full.influxdb],
			organizationId: "org1",
			serverName: "s",
		});
		expect(metricsOnly.yaml).toMatchInlineSnapshot(`
			"data_dir: /var/lib/vector
			sources:
			  host_metrics_source:
			    type: host_metrics
			    scrape_interval_secs: 30
			    collectors:
			      - cpu
			      - memory
			      - disk
			      - filesystem
			      - network
			      - load
			      - host
			    filesystem:
			      filesystems:
			        excludes:
			          - overlay
			          - tmpfs
			          - squashfs
			          - devtmpfs
			          - nsfs
			          - proc
			          - sysfs
			          - devpts
			          - cgroup
			          - cgroup2
			          - mqueue
			          - hugetlbfs
			          - binfmt_misc
			          - debugfs
			          - tracefs
			          - securityfs
			          - pstore
			          - bpf
			          - configfs
			          - fusectl
			          - autofs
			          - efivarfs
			          - selinuxfs
			          - rpc_pipefs
			          - ramfs
			          - rootfs
			          - fuse.lxcfs
			    network:
			      devices:
			        excludes:
			          - veth*
			          - br-*
			          - docker*
			  cadvisor_source:
			    type: prometheus_scrape
			    endpoints:
			      - http://127.0.0.1:4510/metrics
			    scrape_interval_secs: 30
			    scrape_timeout_secs: 10
			transforms:
			  panara_cloud_metrics_scope:
			    type: remap
			    inputs:
			      - host_metrics_source
			      - cadvisor_source
			    drop_on_abort: true
			    source: >-
			      if .namespace != "host" && !starts_with(string!(.name), "container_") {
			      abort }

			      .tags.panara_cloud_server = "s"

			      value = del(.tags.container_label_panara_cloud_organization_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_organization =
			      value }

			      value = del(.tags.container_label_panara_cloud_project)

			      if is_string(value) && value != "" { .tags.panara_cloud_project = value }

			      value = del(.tags.container_label_panara_cloud_project_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_project_id = value
			      }

			      value = del(.tags.container_label_panara_cloud_environment)

			      if is_string(value) && value != "" { .tags.panara_cloud_environment =
			      value }

			      value = del(.tags.container_label_panara_cloud_environment_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_environment_id =
			      value }

			      value = del(.tags.container_label_panara_cloud_application)

			      if is_string(value) && value != "" { .tags.panara_cloud_application =
			      value }

			      value = del(.tags.container_label_panara_cloud_application_id)

			      if is_string(value) && value != "" { .tags.panara_cloud_application_id =
			      value }

			      value = del(.tags.container_label_panara_cloud_service)

			      if is_string(value) && value != "" { .tags.panara_cloud_service = value }

			      del(.tags.id)
			  panara_cloud_metrics_scope_local_only:
			    type: filter
			    inputs:
			      - panara_cloud_metrics_scope
			    condition: .namespace == "host" || .tags.panara_cloud_organization == "org1"
			sinks:
			  sink_in1_metrics:
			    type: influxdb_metrics
			    inputs:
			      - panara_cloud_metrics_scope_local_only
			    endpoint: http://influx.example.com:8086
			    org: acme
			    bucket: servers
			    token: influx-token
			    default_namespace: panara-cloud
			    version: "2"
			    buffer:
			      type: disk
			      max_size: 268435488
			      when_full: block
			"
		`);
		expect(
			buildVectorConfigYaml({
				logProviders: [],
				metricsProviders: [],
				serverName: "s",
			}),
		).toMatchInlineSnapshot(`
			{
			  "skipped": [],
			  "yaml": "data_dir: /var/lib/vector
			sources: {}
			transforms: {}
			sinks: {}
			",
			}
		`);
	});

	test("a provider that cannot be rendered is skipped by name, the rest stay", () => {
		const { yaml, skipped } = buildVectorConfigYaml({
			logProviders: [
				provider("bad1", "elasticsearch", {
					name: "Search",
					endpoint: "es.example.com",
					extraConfig: { username: "elastic" },
				}),
				bare.loki,
			],
			metricsProviders: [
				provider("bad2", "aws_cloudwatch", {
					name: "AWS",
					extraConfig: { metricsNamespace: "AWS/EC2" },
				}),
				provider("bad3", "new_relic", {
					name: "NR",
					extraConfig: { region: "mars" },
				}),
				{ ...bare.loki, providerType: "nope" as never, name: "Unknown" },
			],
			serverName: "s",
		});
		expect(skipped.slice(0, 3)).toEqual([
			"Search: A Password / API Key is required when Username is set (leave both blank for no auth).",
			"AWS: The metrics namespace cannot start with AWS/",
			'NR: New Relic region must be "us" or "eu"',
		]);
		// A type this version does not know (a row written by a newer one).
		expect(skipped[3]).toMatch(/^Unknown: /);
		expect(skipped).toHaveLength(4);
		expect(yaml).not.toContain("bad");
		expect(yaml).toContain("sink_loki2:");
	});

	test("the metrics scope source", () => {
		expect(buildMetricsScopeTransformSource('a"b')).toMatchInlineSnapshot(`
			"if .namespace != "host" && !starts_with(string!(.name), "container_") { abort }
			.tags.panara_cloud_server = "a\\"b"
			value = del(.tags.container_label_panara_cloud_organization_id)
			if is_string(value) && value != "" { .tags.panara_cloud_organization = value }
			value = del(.tags.container_label_panara_cloud_project)
			if is_string(value) && value != "" { .tags.panara_cloud_project = value }
			value = del(.tags.container_label_panara_cloud_project_id)
			if is_string(value) && value != "" { .tags.panara_cloud_project_id = value }
			value = del(.tags.container_label_panara_cloud_environment)
			if is_string(value) && value != "" { .tags.panara_cloud_environment = value }
			value = del(.tags.container_label_panara_cloud_environment_id)
			if is_string(value) && value != "" { .tags.panara_cloud_environment_id = value }
			value = del(.tags.container_label_panara_cloud_application)
			if is_string(value) && value != "" { .tags.panara_cloud_application = value }
			value = del(.tags.container_label_panara_cloud_application_id)
			if is_string(value) && value != "" { .tags.panara_cloud_application_id = value }
			value = del(.tags.container_label_panara_cloud_service)
			if is_string(value) && value != "" { .tags.panara_cloud_service = value }
			del(.tags.id)"
		`);
	});
});

describe("values the agent redacts from collector output", () => {
	test("endpoints, keys and secrets, longest first, once each", () => {
		expect(
			collectSecretValues([
				full.cloudwatch,
				full.loki,
				{ ...full.loki, telemetryProviderId: "again" },
				provider("x", "datadog", {
					apiKey: "k",
					extraConfig: { apiKey: "stray-key-in-extra", site: "not-a-secret" },
				}),
				provider("y", "aws_cloudwatch", {
					extraConfig: { apiSecret: "stray-secret", apiKey: "not-a-password" },
				}),
				provider("z", "loki", { extraConfig: { apiKey: "", username: "u" } }),
			]),
		).toMatchInlineSnapshot(`
			[
			  "stray-key-in-extra",
			  "loki.example.com/",
			  "stray-secret",
			  "AKIAEXAMPLE",
			  "aws-secret",
			  "loki-token",
			  "k",
			]
		`);
		expect(collectSecretValues([])).toEqual([]);
	});
});
