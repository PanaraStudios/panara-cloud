"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { GoToIcon, WhatsNewIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui-kit/callout";
import { errorMessage } from "@/lib/auth/errors";
import { publicChangelogLink } from "@/lib/public-changelog";
import { usePathname } from "@/lib/router";

export function UpdateNotice() {
	// The login drops for a moment while a password or 2FA change renews it.
	const { isAuthenticated } = useConvexAuth();
	const view = useQuery(api.updates.view, isAuthenticated ? {} : "skip");
	const dismiss = useMutation(api.updates.dismissNotice);
	const pathname = usePathname();
	if (!view?.showNotice || !view.version || pathname === "/whats-new") {
		return null;
	}
	return (
		<Callout
			icon={WhatsNewIcon}
			title={`Updated to ${view.version}`}
			description="This panel now runs the new release. The changelog lists what changed."
			onDismiss={() => {
				dismiss({}).catch((error) => toast.error(errorMessage(error)));
			}}
		>
			<Button
				variant="outline"
				nativeButton={false}
				render={
					<a
						href={publicChangelogLink(view.version)}
						target="_blank"
						rel="noopener noreferrer"
					>
						See what's new
						<GoToIcon data-icon="inline-end" />
					</a>
				}
			/>
		</Callout>
	);
}
