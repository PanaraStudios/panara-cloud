import { ComposeBackupSchedulePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit database backup" };

export default function Page() {
	const { backupId } = useParams<{ backupId: string }>();
	return <ComposeBackupSchedulePage backupId={backupId} />;
}
