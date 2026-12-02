"use client";

import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { ConvexReactClient } from "convex/react";
import { useState } from "react";
import { StepUpDialog } from "@/components/auth/step-up-dialog";
import { authClient } from "@/lib/auth/client";
import { retryAfterStepUp } from "@/lib/auth/step-up";

export function AuthProvider({
	url,
	children,
}: {
	url: string;
	children: React.ReactNode;
}) {
	const [client] = useState(() => retryAfterStepUp(new ConvexReactClient(url)));
	return (
		<ConvexBetterAuthProvider client={client} authClient={authClient}>
			{children}
			<StepUpDialog />
		</ConvexBetterAuthProvider>
	);
}
