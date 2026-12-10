import { PanelBackupSchedulePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New panel backup" };

export default function Page() {
	return <PanelBackupSchedulePage />;
}
