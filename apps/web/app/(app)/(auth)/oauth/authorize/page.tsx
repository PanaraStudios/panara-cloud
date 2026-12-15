import { Suspense } from "react";
import { OAuthConsent } from "@/components/auth/oauth-consent";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Connect an app" };

export default function Page() {
	return (
		<Suspense>
			<OAuthConsent />
		</Suspense>
	);
}
