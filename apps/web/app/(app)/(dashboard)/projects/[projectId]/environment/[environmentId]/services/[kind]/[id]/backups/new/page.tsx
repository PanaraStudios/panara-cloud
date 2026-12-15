import { DatabaseBackupSchedulePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New backup schedule" };

export default function Page() {
	return <DatabaseBackupSchedulePage />;
}
