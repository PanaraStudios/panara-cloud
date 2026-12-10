import { DnsProviderPage } from "@/components/dashboard/settings/dns/handle-dns-provider";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New DNS provider" };

export default function Page() {
	return <DnsProviderPage />;
}
