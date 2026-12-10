"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useJobLogs } from "@/components/dashboard/application/deployments/use-deployments";
import { LogViewer } from "@/components/dashboard/docker/logs/log-viewer";
import { useLogText } from "@/components/dashboard/docker/logs/use-log-buffer";
import { ArrowLeftIcon, ArrowRightIcon, DeployIcon } from "@/components/glyphs";
import { BuildTypeIcon } from "@/components/icons/service-icons";
import { useCancelJob } from "@/components/shared/use-cancel-job";
import { Button } from "@/components/ui/button";
import { Loader } from "@/components/ui/loader";
import { Switch } from "@/components/ui/switch";
import {
	CopyButton,
	NotFoundState,
	ToneBadge,
} from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { useShortcut } from "@/lib/dashboard/use-shortcut";
import { deploymentFacts } from "@/lib/deployment-facts";
import { deploymentLogStart } from "@/lib/log-start";
import { serviceUrl } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { useParams, useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";
import { RollbackDialog } from "./deployments";
import { useService } from "./service-context";
import {
	deploymentDuration,
	deploymentStatus,
	deploymentTitle,
	deploymentTrigger,
	shortSha,
	useServiceDeployments,
} from "./use-service-deployments";

const EXTRA_LOGS_MARKER =
	"===================================EXTRA LOGS============================================";

function useNow(active: boolean) {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [active]);
	return now;
}

export function DeploymentDetail() {
	const { deploymentId } = useParams<{ deploymentId: string }>();
	const { service, pending, actions } = useService();
	const router = useRouter();
	const permissions = usePermissions();
	const deployments = useServiceDeployments(service);
	const row = deployments?.find((item) => item._id === deploymentId);
	const live = deployments?.find((item) => item.live);
	const { text, marks, isLoading } = useJobLogs(row?.jobId);
	const [showExtra, setShowExtra] = useState(false);
	const [rollingBack, setRollingBack] = useState(false);
	const running = row?.status === "running" || row?.status === "queued";
	const now = useNow(running);
	const cancelJob = useCancelJob();

	const extraAt = text.indexOf(EXTRA_LOGS_MARKER);
	const hasExtra = extraAt !== -1;
	const output = useMemo(() => {
		if (showExtra || extraAt === -1) return text;
		return text.slice(0, text.lastIndexOf("\n", extraAt) + 1);
	}, [text, extraAt, showExtra]);
	// A deployment that failed before printing anything still has its error.
	const source = useLogText(
		output.trim() ? output : (row?.error ?? ""),
		output.trim() ? marks : undefined,
	);
	const back = serviceUrl(
		service.ref,
		service.family === "database" ? undefined : "deployments",
	);

	useShortcut("Escape", () => {
		router.push(back);
	});

	if (deployments !== undefined && !row) {
		return (
			<NotFoundState
				icon={DeployIcon}
				noun="deployment"
				backHref={back}
				description="It may have been cleared, or it is older than the latest 50."
			/>
		);
	}

	const status = row ? deploymentStatus(row) : null;
	const duration = row ? deploymentDuration(row, now) : null;
	// Redeploy and Rebuild are the service's, in the header; going back to
	// an older build is about this deployment, so it is offered here.
	const canRollback =
		service.family === "application" &&
		row?.rollback &&
		row.status === "succeeded" &&
		!row.live &&
		permissions.deployment.create;
	const failedWhileLive =
		row?.status === "failed" &&
		live !== undefined &&
		live._creationTime < row._creationTime;
	const app = service.application;
	const builder =
		app?.sourceType === "docker"
			? "Docker image"
			: app
				? ({
						dockerfile: "Dockerfile",
						nixpacks: "Nixpacks",
						railpack: "Railpack",
						heroku_buildpacks: "Heroku buildpacks",
						paketo_buildpacks: "Paketo buildpacks",
						static: "Static",
					}[app.buildType] ?? app.buildType)
				: service.compose
					? service.compose.composeType === "stack"
						? "Docker stack"
						: "Docker Compose"
					: null;
	const facts = row
		? deploymentFacts({
				status: row.status,
				trigger: deploymentTrigger(row),
				createdAt: row._creationTime,
				startedAt: row.startedAt,
				duration,
				lateCancel: row.lateCancel,
				builder,
				server: service.serverName ?? "Panara Cloud host",
				commit: row.commit,
				branch: app?.branch ?? app?.customGitBranch,
				imageRef: row.imageRef,
				description: row.description,
				now,
			})
		: [];
	const liveSha = shortSha(live);
	const failureCard =
		row?.status === "failed" && (!!row.error || failedWhileLive);

	return (
		<div className="@container/head flex flex-col gap-6">
			<div className="flex flex-col gap-4 @xl/head:flex-row @xl/head:items-start @xl/head:justify-between">
				<div className="flex min-w-0 flex-col gap-1">
					<Link
						href={back}
						aria-keyshortcuts="Escape"
						className="inline-flex w-fit items-center gap-1.5 text-muted-foreground text-sm hover:text-foreground"
					>
						<ArrowLeftIcon className="size-3.5" />
						{service.family === "database" ? "Overview" : "Deployments"}
						<kbd className="ml-1 font-sans text-faint-foreground text-xs max-sm:hidden">
							Esc
						</kbd>
					</Link>
					<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
						<h2 className="min-w-0 truncate font-semibold text-foreground text-lg">
							{row ? deploymentTitle(row) : "Deployment"}
						</h2>
						{status ? (
							<ToneBadge tone={status.tone} label={status.label} />
						) : null}
					</div>
					{/* One line of facts. The dot stays with the fact before it, so
					    a line that wraps never starts with one. */}
					{facts.length > 0 ? (
						<p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted-foreground text-sm">
							{facts.map((fact, index) => (
								<span
									key={fact.key}
									className="inline-flex min-w-0 max-w-full items-center gap-1.5"
								>
									{fact.key === "builder" ? (
										<BuildTypeIcon
											type={
												app?.sourceType === "docker"
													? "docker"
													: (app?.buildType ?? "")
											}
										/>
									) : null}
									<span
										title={fact.title}
										className={cn(
											"min-w-0 truncate",
											fact.mono && "font-mono text-[13px] text-foreground",
										)}
									>
										{fact.text}
									</span>
									{fact.copy ? (
										<span className="-my-1 -ml-1 inline-flex shrink-0">
											<CopyButton
												value={fact.copy}
												label={
													fact.key === "commit" ? "Commit SHA" : "Image tag"
												}
											/>
										</span>
									) : null}
									{index < facts.length - 1 ? (
										<span aria-hidden="true">·</span>
									) : null}
								</span>
							))}
						</p>
					) : null}
				</div>
				{row && running && permissions.deployment.cancel ? (
					<Button
						variant="outline"
						className="shrink-0"
						disabledReason={
							pending?.activity?.jobId === row.jobId
								? actions.cancel.reason
								: null
						}
						onClick={() =>
							cancelJob(row.jobId).catch((error) =>
								toast.error(errorMessage(error)),
							)
						}
					>
						Cancel deployment
					</Button>
				) : null}
				{canRollback ? (
					<Button
						variant="outline"
						className="shrink-0"
						disabledReason={actions.rollback.reason}
						onClick={() => setRollingBack(true)}
					>
						Roll back to this deployment
					</Button>
				) : null}
			</div>

			{/* What went wrong, and whether visitors noticed: one card, above
			    the log. */}
			{row && failureCard ? (
				<div className="flex flex-col rounded-xl border border-border bg-card text-sm">
					<div className="flex gap-2.5 px-4 py-3">
						<span className="mt-[7px] size-2 shrink-0 rounded-full bg-destructive" />
						<div className="flex min-w-0 flex-col gap-0.5">
							<p className="font-medium">The deployment failed.</p>
							{row.error ? (
								<p className="break-words font-mono text-[13px] text-muted-foreground">
									{row.error}
								</p>
							) : null}
						</div>
					</div>
					{failedWhileLive ? (
						<div className="flex flex-col gap-2 border-border border-t px-4 py-3 sm:flex-row sm:items-center">
							<span className="size-2 shrink-0 rounded-full bg-success max-sm:hidden" />
							<p className="min-w-0 flex-1">
								Nothing broke for visitors:{" "}
								{liveSha ? (
									<>
										<span className="font-mono text-[13px]">{liveSha}</span>{" "}
										kept serving traffic.
									</>
								) : (
									"the live deployment kept serving traffic."
								)}
							</p>
							<Link
								href={serviceUrl(service.ref, "logs")}
								className="inline-flex shrink-0 items-center gap-1 font-medium hover:underline"
							>
								Open {service.name} logs
								<ArrowRightIcon className="size-3.5" />
							</Link>
						</div>
					) : null}
				</div>
			) : null}

			<LogViewer
				source={source}
				follow={running}
				start={row ? deploymentLogStart(row.status) : "follow"}
				resetKey={deploymentId}
				kind="deployment"
				// The rest of the screen on desktop: what sits above the log is the
				// header, the summary and, on a failure, its card.
				className={cn(
					"h-[28rem]",
					!failureCard
						? "lg:h-[max(20rem,calc(var(--app-vh)-22.5rem))]"
						: failedWhileLive
							? "lg:h-[max(20rem,calc(var(--app-vh)-30.75rem))]"
							: "lg:h-[max(20rem,calc(var(--app-vh)-27.75rem))]",
				)}
				fileName={() => `${service.appName}-deployment-${deploymentId}`}
				toolbarEnd={
					hasExtra ? (
						<div className="mr-2 flex items-center gap-2 text-muted-foreground text-sm">
							<Switch
								id="extra-logs"
								checked={showExtra}
								onCheckedChange={setShowExtra}
							/>
							<label htmlFor="extra-logs">Extra logs</label>
						</div>
					) : null
				}
				empty={
					isLoading || deployments === undefined ? (
						<Loader size="md" label="Loading" />
					) : row?.status === "queued" ? (
						"Waiting for an agent to pick up this deployment…"
					) : (
						"No output."
					)
				}
			/>
			<RollbackDialog
				row={rollingBack && row ? row : null}
				live={live}
				onOpenChange={(open) => {
					if (!open) setRollingBack(false);
				}}
			/>
		</div>
	);
}
