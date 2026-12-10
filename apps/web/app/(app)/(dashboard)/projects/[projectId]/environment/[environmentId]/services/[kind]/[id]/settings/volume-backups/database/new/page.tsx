import { ComposeBackupSchedulePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New database backup" };

export default function Page() {
	return <ComposeBackupSchedulePage />;
}
