import { createRoot } from "react-dom/client";
import { DnsCheckBadge } from "@/components/service-settings/sections/dns-check-badge";

const root = document.getElementById("root");
if (root) {
	createRoot(root).render(
		<main>
			<section aria-label="Matching DNS">
				<DnsCheckBadge check={{ isValid: true, resolvedIp: "203.0.113.7" }} />
			</section>
			<section aria-label="Load balancer">
				<DnsCheckBadge
					check={{
						isValid: true,
						ipMismatch: true,
						resolvedIp: "1.2.3.4",
						error:
							"Points to 1.2.3.4, not this server (203.0.113.7) — fine behind a proxy or load balancer",
					}}
				/>
			</section>
			<section aria-label="Unresolvable">
				<DnsCheckBadge
					check={{
						isValid: false,
						error: "No DNS records found for shop.example.com",
					}}
				/>
			</section>
		</main>,
	);
}
