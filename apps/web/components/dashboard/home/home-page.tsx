"use client";

import { api } from "@panara-cloud/backend/api";
import { useQuery } from "convex/react";
import { useEffect } from "react";
import { SetupChecklist } from "@/components/dashboard/setup/setup-checklist";
import {
	SETUP_URL,
	usePanelSetupStatus,
} from "@/components/dashboard/setup/use-panel-setup";
import {
	ArrowRightIcon,
	MailIcon,
	NewProjectIcon,
	UpdateIcon,
} from "@/components/glyphs";
import { Monogram } from "@/components/icons/service-icons";
import { NewProjectDialog } from "@/components/project-pages/new-project-dialog";
import {
	STATUS_ORDER,
	servicesSummary,
} from "@/components/project-pages/project-summary";
import { StatusDot } from "@/components/project-pages/service-status";
import { TimeAgo } from "@/components/project-pages/time-ago";
import { useAvailableUpdate } from "@/components/shell/header-controls";
import { usePendingInvitations } from "@/components/shell/invitations-bell";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui-kit/callout";
import {
	PageHeader,
	StatCell,
	StatStrip,
} from "@/components/ui-kit/primitives";
import { UpdateNotice } from "@/components/whats-new/update-notice";
import { authClient } from "@/lib/auth/client";
import { useNavigationTree } from "@/lib/navigation-tree";
import { useIsInstanceAdmin, useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import { HomeSection } from "./home-section";
import { RecentActivity } from "./recent-activity";

// Home, where the panel opens: what needs attention first (a release, an
// invitation, the setup steps), then the organization at a glance. On a
// fresh installation the instance administrator starts on the panel setup
// instead, until they finish or skip it; only this page sends them there,
// so its steps can link anywhere.
export const HomePage = () => {
	const router = useRouter();
	const status = usePanelSetupStatus();
	const due = status?.shouldShowOnboarding === true;

	useEffect(() => {
		if (due) router.replace(SETUP_URL);
	}, [due, router]);

	if (status === undefined || due) return null;
	return <Home />;
};

const greeting = (name: string | undefined) => {
	const hour = new Date().getHours();
	const part =
		hour < 5
			? "Good evening"
			: hour < 12
				? "Good morning"
				: hour < 18
					? "Good afternoon"
					: "Good evening";
	const first = name?.trim().split(/\s+/)[0];
	return first ? `${part}, ${first}` : part;
};

function Home() {
	const { active } = useOrganization();
	const permissions = usePermissions();
	const session = authClient.useSession();
	const overview = useQuery(api.platform.overview.home, {
		organizationId: active.id,
	});
	return (
		<div className="flex w-full flex-col gap-6">
			<PageHeader
				title={greeting(session.data?.user.name)}
				description={`${active.name} at a glance.`}
			>
				{permissions.project.create ? <NewProjectDialog /> : null}
			</PageHeader>
			{/* Banners sit closer together than the sections under them. */}
			<div className="flex flex-col gap-3 empty:hidden">
				<UpdateNotice />
				<UpdateAvailable />
				<Invitations />
			</div>
			<SetupChecklist />
			{overview ? (
				overview.projects === 0 ? (
					<FirstProject canCreate={permissions.project.create} />
				) : (
					<Overview overview={overview} />
				)
			) : null}
			{overview && overview.projects > 0 ? <RecentProjects /> : null}
			{permissions.deployment.read ? <RecentActivity /> : null}
		</div>
	);
}

/** A newer release, for the instance administrator. */
function UpdateAvailable() {
	const latest = useAvailableUpdate();
	if (!latest) return null;
	return (
		<Callout
			icon={UpdateIcon}
			title={`Panara Cloud ${latest} is available`}
			description="See what changed and install it when it suits you."
		>
			<Button
				nativeButton={false}
				render={
					<Link href="/whats-new">
						See what's new
						<ArrowRightIcon data-icon="inline-end" />
					</Link>
				}
			/>
		</Callout>
	);
}

function Invitations() {
	const invitations = usePendingInvitations();
	return invitations.map((invitation) => (
		<Callout
			key={invitation.id}
			tone="success"
			icon={MailIcon}
			title={`You are invited to ${invitation.organizationName ?? "an organization"}`}
			description={`You were invited as ${invitation.role}. Open the invitation to accept or decline it.`}
		>
			<Button
				variant="outline"
				nativeButton={false}
				render={
					<Link href={`/invitation?id=${invitation.id}`}>
						View invitation
						<ArrowRightIcon data-icon="inline-end" />
					</Link>
				}
			/>
		</Callout>
	));
}

function FirstProject({ canCreate }: { canCreate: boolean }) {
	return (
		<Callout
			icon={NewProjectIcon}
			title="Ship your first project"
			description="Projects hold the apps, databases and compose stacks that ship together. This server is ready to run them."
		>
			{canCreate ? (
				<NewProjectDialog />
			) : (
				<span className="text-muted-foreground text-sm">
					Ask an administrator to create one or to give you access.
				</span>
			)}
		</Callout>
	);
}

type HomeOverview = NonNullable<
	ReturnType<typeof useQuery<typeof api.platform.overview.home>>
>;

function Overview({ overview }: { overview: HomeOverview }) {
	const tree = useNavigationTree();
	// The panel's own host is a server too, for whoever may open it.
	const instanceAdmin = useIsInstanceAdmin();
	const more = overview.capped ? "+" : "";
	return (
		<StatStrip>
			<StatCell label="Projects" big>
				{overview.projects}
				{more}
			</StatCell>
			<StatCell label="Services" big>
				{overview.services}
				{more}
			</StatCell>
			<StatCell label="Live" big>
				{overview.status.running}
			</StatCell>
			<StatCell label="Failed" big>
				<span className={overview.status.error > 0 ? "text-destructive" : ""}>
					{overview.status.error}
				</span>
			</StatCell>
			{tree?.servers ? (
				<StatCell label="Servers" big>
					{tree.servers.length + (instanceAdmin ? 1 : 0)}
				</StatCell>
			) : null}
		</StatStrip>
	);
}

const RECENT_PROJECTS = 5;

/** The projects deployed to last, with their services in a few words. */
function RecentProjects() {
	const { active } = useOrganization();
	const all = useQuery(api.projects.all, { organizationId: active.id });
	const projects = [...(all ?? [])]
		.sort(
			(a, b) =>
				(b.lastDeployAt ?? b.createdAt) - (a.lastDeployAt ?? a.createdAt),
		)
		.slice(0, RECENT_PROJECTS);
	if (projects.length === 0) return null;
	return (
		<HomeSection title="Projects" href="/projects" linkLabel="All projects">
			{/* Sized by the list, not the window: beside the sidebar at 768 the
			    list is phone-narrow, and the name must keep its room. */}
			<ul className="@container/projects divide-y divide-border">
				{projects.map((project) => {
					const environment =
						project.environments.find((entry) => entry.isDefault) ??
						project.environments[0];
					const services = project.environments.flatMap(
						(entry) => entry.services,
					);
					const counts = STATUS_ORDER.map((status) => ({
						status,
						count: services.filter((service) => service.status === status)
							.length,
					})).filter((entry) => entry.count > 0);
					return (
						<li key={project.projectId}>
							<Link
								href={
									environment
										? `/projects/${project.projectId}/environment/${environment.environmentId}`
										: `/projects/${project.projectId}/settings`
								}
								className="flex min-h-14 items-center gap-3 px-4 py-2 text-sm outline-hidden transition-colors hover:bg-row-hover focus-visible:bg-row-hover"
							>
								<Monogram name={project.name} className="size-8 rounded-lg" />
								<span className="min-w-0 flex-1 truncate font-medium">
									{project.name}
								</span>
								<span className="flex shrink-0 items-center gap-2 text-muted-foreground">
									<span className="flex items-center gap-1 @max-lg/projects:hidden">
										{services.slice(0, 6).map((service) => (
											<StatusDot key={service.id} status={service.status} />
										))}
									</span>
									{services.length === 0
										? "No services"
										: servicesSummary(counts, services.length)}
								</span>
								<span className="w-28 shrink-0 text-right text-muted-foreground @max-sm/projects:hidden">
									{project.lastDeployAt ? (
										<TimeAgo time={project.lastDeployAt} />
									) : (
										"Never deployed"
									)}
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
		</HomeSection>
	);
}
