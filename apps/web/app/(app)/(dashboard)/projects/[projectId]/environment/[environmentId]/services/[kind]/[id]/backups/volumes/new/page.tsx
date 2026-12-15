import { DatabaseVolumeBackupPage } from "@/components/dashboard/application/volume-backups/volume-backup-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New volume backup" };

export default function Page() {
	return <DatabaseVolumeBackupPage />;
}
