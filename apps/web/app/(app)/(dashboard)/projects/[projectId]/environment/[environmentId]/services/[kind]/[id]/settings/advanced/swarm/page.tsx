import { SwarmSettingsPage } from "@/components/dashboard/application/advanced/cluster/swarm-settings-page";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Cluster settings" };

export default function Page() {
	return <SwarmSettingsPage />;
}
