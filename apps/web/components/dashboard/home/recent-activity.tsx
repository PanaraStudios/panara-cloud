"use client";

import { api } from "@panara-cloud/backend/api";
import { usePaginatedQuery } from "convex/react";
import {
	type ServiceStatus,
	StatusDot,
} from "@/components/project-pages/service-status";
import { TimeAgo } from "@/components/project-pages/time-ago";
import { ServiceIcon } from "@/components/service/service-icon";
import { isServiceKind, serviceUrl } from "@/lib/navigation";
import { useOrganization } from "@/lib/organization";
import Link from "@/lib/router/link";
import { HomeSection } from "./home-section";

const RECENT = 5;

const DEPLOYMENT_DOT: Record<string, ServiceStatus> = {
	done: "done",
	running: "running",
	error: "error",
	cancelled: "idle",
};

const DEPLOYMENT_WORD: Record<string, string> = {
	done: "is live",
	running: "is deploying",
	error: "failed",
	cancelled: "was cancelled",
};

/** The last few deployments across the organization, on Home. */
export function RecentActivity() {
	const { active } = useOrganization();
	const { results, status } = usePaginatedQuery(
		api.platform.overview.deployments,
		{ organizationId: active.id },
		{ initialNumItems: RECENT },
	);
	if (status === "LoadingFirstPage" || results.length === 0) return null;
	return (
		<HomeSection
			title="Recent activity"
			href="/activity/deployments"
			linkLabel="All activity"
		>
			<ul className="divide-y divide-border">
				{results.slice(0, RECENT).map((row) => {
					const service = row.service;
					const href =
						service.type === "application" || service.type === "compose"
							? serviceUrl(
									{
										projectId: service.projectId,
										environmentId: service.environmentId,
										kind: service.type,
										id: service.id,
									},
									`deployments/${row.deploymentId}`,
								)
							: undefined;
					return (
						<li key={row.deploymentId}>
							<Link
								href={href ?? "/activity/deployments"}
								className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm outline-hidden transition-colors hover:bg-row-hover focus-visible:bg-row-hover"
							>
								<StatusDot status={DEPLOYMENT_DOT[row.status] ?? "idle"} />
								<span className="min-w-0 flex-1 truncate">
									Deployment {DEPLOYMENT_WORD[row.status] ?? row.status}
									<span className="text-muted-foreground"> · {row.title}</span>
								</span>
								<span className="flex shrink-0 items-center gap-2 text-muted-foreground max-sm:hidden">
									{isServiceKind(service.type) ? (
										<ServiceIcon kind={service.type} className="size-3.5" />
									) : null}
									{service.projectName} / {service.name}
								</span>
								<span className="w-28 shrink-0 text-right text-muted-foreground">
									<TimeAgo time={new Date(row.createdAt).getTime()} />
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
		</HomeSection>
	);
}
