import { DatabaseBackupSchedulePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit backup schedule" };

export default function Page() {
	const { backupId } = useParams<{ backupId: string }>();
	return <DatabaseBackupSchedulePage backupId={backupId} />;
}
