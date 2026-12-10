"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useQuery } from "convex/react";
import { AddIcon, FolderIcon } from "@/components/glyphs";
import {
	SERVICE_STATUS,
	StatusDot,
} from "@/components/project-pages/service-status";
import { ServiceIcon } from "@/components/service/service-icon";
import { SectionMenu } from "@/components/shell/section-menu";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { NestedPage, PageHeader } from "@/components/ui-kit/primitives";
import {
	defaultEnvironmentOf,
	environmentUrl,
	isServiceKind,
	navLevel,
	PROJECTS_URL,
	projectNav,
	projectSettingsSections,
	projectSettingsUrl,
	projectUrl,
	serviceUrl,
	visibleItems,
} from "@/lib/navigation";
import { treeStatus, useNavigationTree } from "@/lib/navigation-tree";
import { useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { useParams, usePathname } from "@/lib/router";
import Link from "@/lib/router/link";

const count = (services: number) =>
	services === 1 ? "1 service" : `${services} services`;

/** The project's menu in the second sidebar: Services · Shared variables ·
    Settings, then the environment's services, so one click opens one. */
function ProjectSectionMenu({
	projectId,
	environmentId,
}: {
	projectId: string;
	environmentId: string | undefined;
}) {
	const permissions = usePermissions();
	const { active } = useOrganization();
	const settingsSections = projectSettingsSections(permissions, active.role);
	const tree = useNavigationTree();
	const project = tree?.projects.find((item) => item.projectId === projectId);
	if (!project) {
		// Still loading: the second sidebar shows its skeleton. A project that
		// isn't there (deleted, or not shared with this member) still says
		// where this is and leads back.
		return tree ? (
			<SectionMenu
				menu={{
					label: "Project",
					back: { label: "Projects", href: PROJECTS_URL },
					head: {
						mark: <FolderIcon />,
						title: "Project",
						detail: "Not available",
					},
					groups: [],
				}}
			/>
		) : null;
	}
	const environment =
		project.environments.find((item) => item.environmentId === environmentId) ??
		defaultEnvironmentOf(project.environments);
	const services = (environment?.services ?? []).filter((service) =>
		isServiceKind(service.type),
	);
	return (
		<SectionMenu
			menu={{
				label: project.name,
				head: {
					mark: (
						<span className="font-semibold text-foreground text-sm uppercase">
							{project.name.charAt(0)}
						</span>
					),
					title: project.name,
					detail:
						project.environments.length > 1 && environment
							? environment.name
							: count(services.length),
				},
				groups: [
					{
						items: environment
							? visibleItems(
									projectNav(projectId, environment.environmentId),
									permissions,
								).map((item) => ({
									title: item.title,
									href: item.url,
									icon: item.icon,
									// Settings is one page; its sections are its rows.
									...(item.url === projectSettingsUrl(projectId) &&
									settingsSections.length > 1
										? {
												inPage: true,
												children: settingsSections.map((section) => ({
													title: section.title,
													href: projectSettingsUrl(projectId, section.slug),
													icon: section.icon,
												})),
											}
										: {}),
								}))
							: [],
					},
					...(environment && services.length > 0
						? [
								{
									heading: "Services",
									items: services.map((service) => ({
										title: service.name,
										href: serviceUrl({
											projectId,
											environmentId: environment.environmentId,
											kind: isServiceKind(service.type)
												? service.type
												: "application",
											id: service.id,
										}),
										mark: isServiceKind(service.type) ? (
											<ServiceIcon
												kind={service.type}
												icon={service.icon}
												className="size-4!"
												imageClassName="size-4.5"
											/>
										) : null,
										trailing: (
											<>
												<StatusDot
													status={service.status}
													runtime={service.runtime ?? undefined}
												/>
												<span className="sr-only">
													{SERVICE_STATUS[treeStatus(service)].label}
												</span>
											</>
										),
									})),
								},
							]
						: []),
				],
			}}
		/>
	);
}

/** A project's header above its own pages (Services · Shared variables ·
    Settings), and its menu in the second sidebar on every page of it but a
    service's, which brings its own. */
export function ProjectWorkspace({ children }: { children: React.ReactNode }) {
	const { projectId, environmentId } = useParams<{
		projectId: string;
		environmentId?: string;
	}>();
	const pathname = usePathname();
	const permissions = usePermissions();
	const { active } = useOrganization();
	const { isAuthenticated } = useConvexAuth();
	const projects = useQuery(
		api.projects.all,
		isAuthenticated ? { organizationId: active.id } : "skip",
	);
	const menu =
		navLevel(pathname).level === "project" ? (
			<ProjectSectionMenu projectId={projectId} environmentId={environmentId} />
		) : null;
	const rest = pathname.slice(projectUrl(projectId).length);
	const own =
		rest === "/settings" || /^\/environment\/[^/]+(\/variables)?$/.test(rest);
	const project = projects?.find((item) => item.projectId === projectId);
	// Its other pages (the new-service flow, a service) are pages of their
	// own; a project that doesn't exist: the page says so.
	if (!own || (projects && !project)) {
		return (
			<>
				{menu}
				{children}
			</>
		);
	}

	const environment =
		project?.environments.find(
			(item) => item.environmentId === environmentId,
		) ??
		project?.environments.find((item) => item.isDefault) ??
		project?.environments[0];
	const services = environmentId
		? (environment?.services.length ?? 0)
		: (project?.environments.flatMap((item) => item.services).length ?? 0);

	return (
		<div className="flex w-full flex-1 flex-col gap-6">
			{menu}
			{project ? (
				<PageHeader
					title={project.name}
					description={[project.description, count(services)]
						.filter(Boolean)
						.join(" · ")}
				>
					{permissions.service.create && environment ? (
						<Button
							nativeButton={false}
							render={
								<Link
									href={`${environmentUrl(projectId, environment.environmentId)}/new`}
								/>
							}
						>
							<AddIcon data-icon="inline-start" />
							New service
						</Button>
					) : null}
				</PageHeader>
			) : (
				<div className="flex flex-col gap-2" aria-busy="true">
					<Skeleton className="h-7 w-48" />
					<Skeleton className="h-4 w-32" />
				</div>
			)}
			<NestedPage>{children}</NestedPage>
		</div>
	);
}
