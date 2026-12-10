import { PanelBackupSchedulePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit panel backup" };

export default function Page() {
	const { backupId } = useParams<{ backupId: string }>();
	return <PanelBackupSchedulePage backupId={backupId} />;
}
