import { PreviewSettingsPage } from "@/components/dashboard/application/preview-deployments/preview-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Edit preview settings" };

export default function Page() {
	return <PreviewSettingsPage />;
}
