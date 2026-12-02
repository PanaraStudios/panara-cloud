import { OrganizationSecurityPage } from "@/components/settings/security-settings";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Security" };

export default function Page() {
	return <OrganizationSecurityPage />;
}
