import { Suspense } from "react";
import { SettingsSubPage } from "@/components/service-settings/sub-page";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New mount" };

export default function Page() {
	return (
		<Suspense>
			<SettingsSubPage list="volumes" />
		</Suspense>
	);
}
