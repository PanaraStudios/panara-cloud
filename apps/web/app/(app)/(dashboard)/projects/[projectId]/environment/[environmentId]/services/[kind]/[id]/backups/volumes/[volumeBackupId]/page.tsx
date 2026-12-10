import { DatabaseVolumeBackupPage } from "@/components/dashboard/application/volume-backups/volume-backup-pages";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit volume backup" };

export default function Page() {
	const { volumeBackupId } = useParams<{ volumeBackupId: string }>();
	return <DatabaseVolumeBackupPage volumeBackupId={volumeBackupId} />;
}
