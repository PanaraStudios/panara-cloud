import { SettingsSubPage } from "@/components/service-settings/sub-page";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit volume backup" };

export default function Page() {
	const { volumeBackupId } = useParams<{ volumeBackupId: string }>();
	return <SettingsSubPage list="volume-backups" itemId={volumeBackupId} />;
}
