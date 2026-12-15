import { PreviewDomainPage } from "@/components/dashboard/application/preview-deployments/preview-pages";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Preview domain" };

export default function Page() {
	const { previewId } = useParams<{ previewId: string }>();
	return <PreviewDomainPage previewId={previewId} />;
}
