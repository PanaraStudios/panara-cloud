"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, usePaginatedQuery } from "convex/react";
import { HistoryIcon } from "@/components/glyphs";
import { AuditRows } from "@/components/settings/audit-log-page";
import { ListLoading } from "@/components/settings/form-kit";
import { Button } from "@/components/ui/button";
import { SettingsCard } from "./shared";

const PAGE = 10;

/** Account → Security: the user's own sign-ins and sign-in changes. */
export function ActivityCard() {
	// Skipped while a session change (2FA, password) swaps the auth token.
	const { isAuthenticated } = useConvexAuth();
	const { results, status, loadMore } = usePaginatedQuery(
		api.audit.mine,
		isAuthenticated ? {} : "skip",
		{ initialNumItems: PAGE },
	);
	return (
		<SettingsCard
			title="Recent activity"
			description="Sign-ins, failed sign-ins and changes to how you sign in, newest first. Kept for 90 days."
		>
			{status === "LoadingFirstPage" ? (
				<ListLoading />
			) : results.length === 0 ? (
				<p className="text-muted-foreground text-sm">Nothing yet.</p>
			) : (
				<>
					<AuditRows rows={results} />
					{status === "CanLoadMore" || status === "LoadingMore" ? (
						<Button
							variant="outline"
							size="sm"
							className="self-start"
							isLoading={status === "LoadingMore"}
							onClick={() => loadMore(PAGE * 2)}
						>
							<HistoryIcon data-icon="inline-start" />
							Show older
						</Button>
					) : null}
				</>
			)}
		</SettingsCard>
	);
}
