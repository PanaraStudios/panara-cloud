import { Suspense } from "react";
import { SettingsSubPage } from "@/components/service-settings/sub-page";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit mount" };

export default function Page() {
	const { mountId } = useParams<{ mountId: string }>();
	return (
		<Suspense>
			<SettingsSubPage list="volumes" itemId={mountId} />
		</Suspense>
	);
}
