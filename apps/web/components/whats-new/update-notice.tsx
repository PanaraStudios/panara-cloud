"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/auth/errors";
import { usePathname } from "@/lib/router";
import Link from "@/lib/router/link";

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
		<div className="flex items-center gap-3 rounded-xl border border-border px-3 py-2 text-sm">
			<p className="min-w-0 flex-1">
				Updated to <span className="font-mono">{view.version}</span>.{" "}
				<Link
					href="/whats-new"
					className="whitespace-nowrap underline underline-offset-2"
				>
					See what's new
				</Link>
			</p>
			<Button
				variant="outline"
				size="sm"
				onClick={() => {
					dismiss({}).catch((error) => toast.error(errorMessage(error)));
				}}
			>
				<XIcon data-icon="inline-start" />
				Dismiss
			</Button>
		</div>
	);
}
