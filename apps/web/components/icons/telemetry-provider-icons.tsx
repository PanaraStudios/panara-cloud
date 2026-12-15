import { brandLogo } from "@/components/icons/brand-logo";
import { AwsIcon } from "@/components/icons/vault-provider-icons";

// Simple Icons has no separate Loki mark; Loki is shown with Grafana's.
export const GrafanaLokiIcon = brandLogo("grafana");
export const DatadogIcon = brandLogo("datadog");
export const BetterStackIcon = brandLogo("betterstack");
export const ElasticsearchIcon = brandLogo("elasticsearch");
export const SplunkIcon = brandLogo("splunk");
export const PrometheusIcon = brandLogo("prometheus");
export const NewRelicIcon = brandLogo("newrelic");
export const InfluxDbIcon = brandLogo("influxdb");

export const telemetryProviderIcons = {
	loki: GrafanaLokiIcon,
	prometheus_remote_write: PrometheusIcon,
	new_relic: NewRelicIcon,
	influxdb: InfluxDbIcon,
	datadog: DatadogIcon,
	aws_cloudwatch: AwsIcon,
	splunk_hec: SplunkIcon,
	elasticsearch: ElasticsearchIcon,
	betterstack: BetterStackIcon,
} as const;
