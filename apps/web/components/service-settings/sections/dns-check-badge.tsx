import { Badge } from "@/components/ui/badge";
import { type DnsCheck, dnsBadge } from "@/lib/dns-status";

const variant = {
	ok: "success",
	warning: "warning",
	invalid: "destructive",
} as const;

export function DnsCheckBadge({ check }: { check: DnsCheck }) {
	const badge = dnsBadge(check);
	return (
		<Badge variant={variant[badge.kind]} title={badge.title}>
			{badge.label}
		</Badge>
	);
}
