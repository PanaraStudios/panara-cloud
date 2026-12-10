// What the domains table shows after a DNS check. A name that resolves to
// some other address is a warning: that is normal behind a proxy or load
// balancer. A name that does not resolve is an error.
export type DnsCheck = {
	isValid?: boolean;
	ipMismatch?: boolean;
	error?: string;
	resolvedIp?: string;
	cdnProvider?: string;
};

export type DnsBadge = {
	kind: "ok" | "warning" | "invalid";
	label: string;
	title?: string;
};

export const dnsBadge = (check: DnsCheck): DnsBadge => {
	if (check.ipMismatch) {
		return {
			kind: "warning",
			label: "Not this server",
			title:
				check.error ??
				`Points to ${check.resolvedIp ?? "another address"}, not this server — fine behind a proxy or load balancer`,
		};
	}
	if (check.isValid) {
		return {
			kind: "ok",
			label: check.cdnProvider ? `DNS ok · ${check.cdnProvider}` : "DNS ok",
			title: check.error ?? check.resolvedIp,
		};
	}
	return {
		kind: "invalid",
		label: "DNS invalid",
		title: check.error ?? check.resolvedIp,
	};
};
