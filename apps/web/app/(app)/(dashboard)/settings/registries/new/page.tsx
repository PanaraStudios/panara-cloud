import { RegistryPage } from "@/components/dashboard/settings/cluster/registry/handle-registry";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New registry" };

export default function Page() {
	return <RegistryPage />;
}
