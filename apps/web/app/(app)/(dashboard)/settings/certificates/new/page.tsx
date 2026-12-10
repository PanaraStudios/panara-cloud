import { CertificatePage } from "@/components/dashboard/settings/certificates/handle-certificate";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New certificate" };

export default function Page() {
	return <CertificatePage />;
}
