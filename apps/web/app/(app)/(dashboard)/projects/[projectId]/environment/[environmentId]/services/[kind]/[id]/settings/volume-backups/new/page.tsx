import { SettingsSubPage } from "@/components/service-settings/sub-page";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New volume backup" };

export default function Page() {
	return <SettingsSubPage list="volume-backups" />;
}
