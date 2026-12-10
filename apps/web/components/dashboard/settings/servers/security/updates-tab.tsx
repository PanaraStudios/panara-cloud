"use client";

import { formatDistanceToNow } from "date-fns";
import { UpdateIcon } from "@/components/glyphs";
import { AlertBlock } from "@/components/shared/alert-block";
import { Badge } from "@/components/ui/badge";
import { ErrorState, LoadingState, SectionHeader } from "./section-header";
import { useSecurityQuery } from "./use-security";

type PendingUpdates = {
	supported: boolean;
	rebootRequired: boolean;
	checkSucceeded: boolean;
	listsUpdatedAt: number | null;
	pendingSecurityUpdates: string[];
	rebootRequiredBy: string[];
};

interface Props {
	serverId: string;
}

const STALE_PACKAGE_LISTS_MS = 7 * 24 * 60 * 60 * 1000;

export const UpdatesTab = ({ serverId }: Props) => {
	const { data, isPending, isError, error, refetch, isRefetching } =
		useSecurityQuery<PendingUpdates>(serverId, "pendingUpdates");

	if (isPending) return <LoadingState label="Checking pending updates..." />;
	if (isError)
		return (
			<ErrorState
				message={error.message}
				onRetry={() => refetch()}
				isRetrying={isRefetching}
			/>
		);

	const pending = data.pendingSecurityUpdates ?? [];
	const rebootRequiredBy = data.rebootRequiredBy ?? [];
	const listsAreStale =
		!data.listsUpdatedAt ||
		Date.now() - data.listsUpdatedAt > STALE_PACKAGE_LISTS_MS;

	return (
		<div className="@container flex min-w-0 flex-col gap-4">
			<SectionHeader
				icon={UpdateIcon}
				title="OS updates"
				description="Operating system security patches available for this server."
				onRefresh={() => refetch()}
				isRefreshing={isRefetching}
			/>

			{!data.supported ? (
				<AlertBlock type="info">
					Update checks are only supported on Debian and Ubuntu servers.
				</AlertBlock>
			) : !data.checkSucceeded ? (
				<AlertBlock type="error">
					Couldn't read the pending updates from apt. Run{" "}
					<code>apt list --upgradable</code> on the server to see the error.
				</AlertBlock>
			) : (
				<div className="grid gap-4 @xl:grid-cols-2">
					<div className="@xl:col-span-2">
						{listsAreStale ? (
							<AlertBlock type="warning">
								The package lists{" "}
								{data.listsUpdatedAt
									? `were last refreshed ${formatDistanceToNow(data.listsUpdatedAt, { addSuffix: true })}`
									: "have never been refreshed"}
								, so this list may be missing updates. Run{" "}
								<code>apt update</code> on the server to refresh them.
							</AlertBlock>
						) : (
							<p className="text-xs text-muted-foreground">
								Package lists refreshed{" "}
								{formatDistanceToNow(data.listsUpdatedAt ?? 0, {
									addSuffix: true,
								})}
								.
							</p>
						)}
					</div>
					<div className="min-w-0 rounded-xl border border-border bg-card p-4">
						<div className="flex items-center justify-between gap-2">
							<h4 className="text-sm font-semibold">
								Pending security updates
							</h4>
							<Badge variant={pending.length > 0 ? "warning" : "success"}>
								{pending.length}
							</Badge>
						</div>
						{pending.length > 0 ? (
							<div className="mt-3 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
								{pending.map((pkg) => (
									<Badge
										key={pkg}
										variant="secondary"
										className="max-w-full font-mono"
										title={pkg}
									>
										<span className="truncate">{pkg}</span>
									</Badge>
								))}
							</div>
						) : (
							<p className="mt-2 text-sm text-muted-foreground">
								The server is up to date.
							</p>
						)}
					</div>
					<div className="min-w-0 rounded-xl border border-border bg-card p-4">
						<div className="flex items-center justify-between gap-2">
							<h4 className="text-sm font-semibold">Reboot required</h4>
							<Badge variant={data.rebootRequired ? "warning" : "success"}>
								{data.rebootRequired ? "Yes" : "No"}
							</Badge>
						</div>
						<p className="mt-2 text-sm text-muted-foreground">
							{data.rebootRequired
								? `Updates to ${rebootRequiredBy.join(", ") || "system packages"} take effect after a reboot.`
								: "No reboot is needed."}
						</p>
					</div>
				</div>
			)}
		</div>
	);
};
