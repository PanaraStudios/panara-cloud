"use client";

import { useEffect, useMemo } from "react";
import { SectionMenu } from "@/components/shell/section-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { NestedPage, toneDotClassName } from "@/components/ui-kit/primitives";
import {
	environmentUrl,
	isServiceKind,
	type ServiceRef,
	SOURCE_SECTION,
	serviceNav,
	serviceUrl,
	sourceTabEvents,
	visibleItems,
} from "@/lib/navigation";
import { useNavigationTree } from "@/lib/navigation-tree";
import { usePermissions } from "@/lib/permissions";
import { useParams, usePathname, useRouter } from "@/lib/router";
import { cn } from "@/lib/utils";
import {
	ServiceProvider,
	statusOf,
	useService,
	useServiceInfo,
} from "./service-context";
import { ServiceHeader } from "./service-header";
import { ServiceIcon } from "./service-icon";
import { usePendingSections } from "./use-pending-changes";

const SECTION_TITLES: Record<string, string> = {
	deployments: "Deployments",
	logs: "Logs",
	metrics: "Metrics",
	source: "Source",
	backups: "Backups",
	settings: "Settings",
};

const WAITING = "Changes waiting for a deploy";

export function useServiceRef(): ServiceRef {
	const params = useParams<{
		projectId: string;
		environmentId: string;
		kind: string;
		id: string;
	}>();
	const { projectId, environmentId, kind, id } = params;
	return useMemo(
		() => ({
			projectId,
			environmentId,
			kind: isServiceKind(kind) ? kind : "application",
			id,
		}),
		[projectId, environmentId, kind, id],
	);
}

/** The service's menu in the second sidebar: Overview · Source ·
    Deployments (Backups for a database, which has no Source) · Logs ·
    Metrics · Settings, with Settings opening its sections. Source, Settings
    and the section a change was made in carry a dot while it waits for a
    deploy. The first row goes back to the project. */
function ServiceSectionMenu() {
	const { service, pending } = useService();
	const permissions = usePermissions();
	const tree = useNavigationTree();
	const changedSections = usePendingSections(service.kind, service.id);
	const project = tree?.projects.find(
		(item) => item.projectId === service.ref.projectId,
	);
	const source = serviceUrl(service.ref, SOURCE_SECTION);
	const settings = serviceUrl(service.ref, "settings");
	const sourceEvents = sourceTabEvents(service.kind);
	const events = pending?.events ?? [];
	const waiting = {
		[source]: events.some((event) => sourceEvents.includes(event.type)),
		[settings]: events.some((event) => !sourceEvents.includes(event.type)),
	};
	const status = statusOf(service.status, pending);
	return (
		<SectionMenu
			menu={{
				label: service.name,
				back: {
					label: project?.name ?? "Project",
					href: environmentUrl(
						service.ref.projectId,
						service.ref.environmentId,
					),
				},
				head: {
					mark: (
						<ServiceIcon
							kind={service.kind}
							icon={service.icon}
							imageClassName="size-6"
						/>
					),
					title: service.name,
					detail: (
						<span className="inline-flex items-center gap-1.5">
							<span
								className={cn(
									"size-1.5 shrink-0 rounded-full",
									toneDotClassName(status.tone),
								)}
							/>
							{status.label}
						</span>
					),
				},
				groups: [
					{
						items: visibleItems(serviceNav(service.ref), permissions).map(
							(item) => ({
								title: item.title,
								href: item.url,
								icon: item.icon,
								dot: waiting[item.url] ? WAITING : undefined,
								inPage: item.children !== undefined,
								children: item.children
									? visibleItems(item.children, permissions).map((child) => ({
											title: child.title,
											href: child.url,
											icon: child.icon,
											dot: changedSections.has(
												child.url.split("/").at(-1) ?? "",
											)
												? WAITING
												: undefined,
										}))
									: undefined,
							}),
						),
					},
				],
			}}
		/>
	);
}

function WorkspaceSkeleton() {
	return (
		<div className="flex flex-col gap-6" aria-busy="true">
			<div className="flex items-center gap-3">
				<Skeleton className="size-10 rounded-lg" />
				<Skeleton className="h-7 w-56" />
			</div>
			<Skeleton className="h-48 w-full" />
		</div>
	);
}

/** Loads the service once for every page of its workspace, renders its
    header above them and its menu in the second sidebar. */
export function ServiceWorkspace({ children }: { children: React.ReactNode }) {
	const ref = useServiceRef();
	const router = useRouter();
	const pathname = usePathname();
	const service = useServiceInfo(ref);
	const section = pathname.slice(serviceUrl(ref).length).split("/")[1] ?? "";

	// Deleting the service empties its query before the delete dialog's own
	// navigation runs, so go where that dialog goes: the environment.
	useEffect(() => {
		if (service === null) {
			router.replace(environmentUrl(ref.projectId, ref.environmentId));
		}
	}, [service, router, ref.projectId, ref.environmentId]);

	useEffect(() => {
		if (service?.name) {
			const title = SECTION_TITLES[section];
			document.title = `${title ? `${title} · ` : ""}${service.name} | Panara Cloud`;
		}
	}, [service?.name, section]);

	if (!service) return <WorkspaceSkeleton />;

	return (
		<ServiceProvider service={service}>
			<ServiceSectionMenu />
			<div className="flex flex-col gap-6 pb-10">
				<ServiceHeader />
				{/* The service is the page's h1; a header inside a section is an h2. */}
				<NestedPage>{children}</NestedPage>
			</div>
		</ServiceProvider>
	);
}
