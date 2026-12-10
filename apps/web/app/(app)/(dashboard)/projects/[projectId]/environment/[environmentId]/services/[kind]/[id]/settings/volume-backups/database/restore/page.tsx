import { ComposeRestorePage } from "@/components/forms/backup-schedule-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Restore a database backup" };

export default function Page() {
	return <ComposeRestorePage />;
}
