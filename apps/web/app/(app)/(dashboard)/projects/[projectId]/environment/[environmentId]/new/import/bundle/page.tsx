import { ImportBundlePage } from "@/components/dashboard/project/add-import";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New compose from a bundle" };

export default function Page() {
	return <ImportBundlePage />;
}
