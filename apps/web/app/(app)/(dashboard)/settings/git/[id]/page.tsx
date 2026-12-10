import { EditProviderPage } from "@/components/dashboard/settings/git/edit-provider-page";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit Git account" };

export default function Page() {
	const { id } = useParams<{ id: string }>();
	return <EditProviderPage id={id} />;
}
