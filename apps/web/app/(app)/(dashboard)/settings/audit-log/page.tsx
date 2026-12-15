import { AuditLogPage } from "@/components/settings/audit-log-page";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Audit log" };

export default function Page() {
	return <AuditLogPage />;
}
