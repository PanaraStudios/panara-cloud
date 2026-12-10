import { TelemetryProviderPage } from "@/components/dashboard/settings/logs-and-metrics/handle-telemetry-provider";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New destination" };

export default function Page() {
	return <TelemetryProviderPage />;
}
