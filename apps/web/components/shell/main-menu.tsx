"use client";

import { useEffect, useState } from "react";
import { AddIcon, ChevronDownIcon, WhatsNewIcon } from "@/components/glyphs";
import { PanelMark } from "@/components/icons/server-icons";
import { Monogram } from "@/components/icons/service-icons";
import { NewProjectDialog } from "@/components/project-pages/new-project-dialog";
import { StatusDot } from "@/components/project-pages/service-status";
import {
	LOCAL_SERVER_NAME,
	serverStatus,
} from "@/components/servers/use-server";
import { ServiceIcon } from "@/components/service/service-icon";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { toneDotClassName } from "@/components/ui-kit/primitives";
import {
	LOCAL_SERVER_ID,
	type NavItem,
	navLevel,
	orgNav,
	PROJECTS_URL,
	serverUrl,
	sidebarState,
	visibleItems,
} from "@/lib/navigation";
import {
	type TreeServer,
	treeStatus,
	useNavigationTree,
} from "@/lib/navigation-tree";
import { useIsInstanceAdmin } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { usePathname } from "@/lib/router";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";
import { type FavoriteRowData, PinButton, useFavoriteRows } from "./favorites";
import { ProjectTree, RowLabel, RowTip, subRow } from "./project-tree";
import { RowSlide } from "./row-slide";
import { GroupHeading } from "./section-menu";
import { NavigationKeys } from "./shortcuts-dialog";

// The main menu: Home · Projects · Activity · Servers, then what the person
// pinned (Favorites), and Settings and What's new at its foot. The Projects
// and Servers rows hold their own lists, which fold: there is no second
// "Projects" or "Servers" heading (owner). In full where a page has no menu of
// its own; beside one it is a rail of icons (`compact`) that opens to this
// over the page.

const SERVERS_URL = "/servers";

const WHATS_NEW: NavItem = {
	title: "What's new",
	url: "/whats-new",
	icon: WhatsNewIcon,
};

const navTooltip = (item: NavItem) => (
	<>
		{item.title}
		<NavigationKeys shortcut={item.shortcut} />
	</>
);

// A label that gives way to the icon on the rail but stays the row's name.
function Label({
	compact,
	children,
}: {
	compact: boolean;
	children: React.ReactNode;
}) {
	return (
		<span
			className={cn(
				"min-w-0 flex-1 truncate transition-opacity duration-150 motion-reduce:transition-none",
				compact && "opacity-0",
			)}
		>
			{children}
		</span>
	);
}

const endButton =
	"flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 [&>svg]:size-3.5";

function MainRow({
	item,
	state,
	compact,
	end,
	below,
	children,
}: {
	item: NavItem;
	state: "current" | "ancestor" | undefined;
	compact: boolean;
	/** Small buttons at the row's end (fold its list, add to it). */
	end?: React.ReactNode[];
	/** The row's own list, under it. */
	below?: React.ReactNode;
	children?: React.ReactNode;
}) {
	const ends = compact ? [] : (end ?? []).filter(Boolean);
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={state === "current"}
				aria-current={state === "current" ? "page" : undefined}
				className={cn(
					state === "ancestor" && "font-medium text-foreground",
					compact && "w-10",
					ends.length === 1 && "pr-9",
					ends.length > 1 && "pr-16",
				)}
				tooltip={
					item.shortcut
						? { hidden: false, children: navTooltip(item) }
						: undefined
				}
				render={<Link href={item.url} />}
			>
				<item.icon />
				<Label compact={compact}>{item.title}</Label>
			</SidebarMenuButton>
			{children}
			{ends.length > 0 ? (
				<div className="absolute top-2 right-1.5 flex items-center gap-0.5">
					{ends}
				</div>
			) : null}
			{compact ? null : below}
		</SidebarMenuItem>
	);
}

/* Folding groups */

const FOLD_KEY = "panara-cloud:sidebar-groups";
type Folded = Record<string, boolean>;

function useFolded() {
	const [folded, setFolded] = useState<Folded>(() => {
		try {
			const stored = JSON.parse(window.localStorage.getItem(FOLD_KEY) ?? "{}");
			return stored && typeof stored === "object" ? stored : {};
		} catch {
			return {};
		}
	});
	useEffect(() => {
		try {
			window.localStorage.setItem(FOLD_KEY, JSON.stringify(folded));
		} catch {}
	}, [folded]);
	return [folded, setFolded] as const;
}

/** Folds the list a main row holds. */
function FoldButton({
	label,
	open,
	onToggle,
}: {
	label: string;
	open: boolean;
	onToggle: () => void;
}) {
	return (
		<button
			type="button"
			aria-label={`${label} list`}
			aria-expanded={open}
			className={endButton}
			onClick={onToggle}
		>
			<ChevronDownIcon
				className={cn(
					"transition-transform duration-150 motion-reduce:transition-none",
					!open && "-rotate-90",
				)}
			/>
		</button>
	);
}

/* Servers */

function ServerRow({
	id,
	href,
	name,
	status,
	current,
}: {
	id: string;
	href: string;
	name: string;
	/** Absent for the panel host, which has no health of its own to show. */
	status?: ReturnType<typeof serverStatus>;
	current: boolean;
}) {
	return (
		<SidebarMenuSubItem className="group/server">
			<RowTip
				always={!!status}
				label={status ? `${name} · ${status.label}` : name}
			>
				<SidebarMenuSubButton
					data-tree-row
					isActive={current}
					aria-current={current ? "page" : undefined}
					className={cn(subRow, "pr-8")}
					render={<Link href={href} />}
				>
					<span className="flex size-4.5 shrink-0 items-center justify-center">
						{status ? (
							<span
								className={cn(
									"size-1.5 rounded-full",
									toneDotClassName(status.tone),
								)}
							/>
						) : (
							<PanelMark className="size-3.5" />
						)}
					</span>
					<RowLabel>{name}</RowLabel>
					{status ? <span className="sr-only">{status.label}</span> : null}
				</SidebarMenuSubButton>
			</RowTip>
			<PinButton
				favorite={{ kind: "server", targetId: id }}
				name={name}
				className="absolute top-0.5 right-1 opacity-0 group-focus-within/server:opacity-100 group-hover/server:opacity-100"
			/>
		</SidebarMenuSubItem>
	);
}

function ServerList({
	servers,
	withHost,
}: {
	servers: TreeServer[];
	withHost: boolean;
}) {
	const level = navLevel(usePathname());
	const activeId = level.level === "server" ? level.serverId : undefined;
	return (
		<SidebarMenuSub aria-label="Servers" className="gap-0.5">
			{withHost ? (
				<ServerRow
					id={LOCAL_SERVER_ID}
					href={serverUrl(LOCAL_SERVER_ID)}
					name={LOCAL_SERVER_NAME}
					current={activeId === LOCAL_SERVER_ID}
				/>
			) : null}
			{servers.map((server) => (
				<ServerRow
					key={server.serverId}
					id={server.serverId}
					href={serverUrl(server.serverId)}
					name={server.name}
					status={serverStatus(server)}
					current={activeId === server.serverId}
				/>
			))}
		</SidebarMenuSub>
	);
}

/* Favorites */

function FavoriteMark({ row }: { row: FavoriteRowData }) {
	if (row.kind === "project") {
		return (
			<Monogram
				name={row.name}
				className="size-4.5 rounded-[5px] border-border-strong bg-card text-[10px]"
			/>
		);
	}
	if (row.kind === "service") {
		return (
			<ServiceIcon
				kind={row.service.type}
				icon={row.service.icon}
				className="size-4!"
				imageClassName="size-4.5"
			/>
		);
	}
	return row.server ? (
		<span className="flex size-4.5 items-center justify-center rounded-[5px] border border-border-strong bg-card font-medium text-[10px] text-muted-foreground uppercase">
			{row.name.charAt(0)}
		</span>
	) : (
		<PanelMark className="size-4!" />
	);
}

/** Whether a favourite is the page that is open (a service, a server, a
    project's own pages). */
function isOpenFavorite(row: FavoriteRowData, pathname: string) {
	const level = navLevel(pathname);
	if (row.kind === "service") {
		return level.level === "service" && level.id === row.service.id;
	}
	if (row.kind === "server") {
		return (
			level.level === "server" &&
			level.serverId === (row.server?.serverId ?? LOCAL_SERVER_ID)
		);
	}
	return level.level === "project" && level.projectId === row.project.projectId;
}

function FavoriteRow({
	row,
	open,
	compact,
}: {
	row: FavoriteRowData;
	open: boolean;
	compact: boolean;
}) {
	const status = row.kind === "service" ? treeStatus(row.service) : undefined;
	return (
		<SidebarMenuItem className="group/favorite">
			<SidebarMenuButton
				isActive={open}
				aria-current={open ? "page" : undefined}
				className={cn(compact ? "w-10" : "pr-9")}
				render={<Link href={row.href} />}
			>
				<span className="flex size-4 shrink-0 items-center justify-center">
					<FavoriteMark row={row} />
				</span>
				<Label compact={compact}>{row.name}</Label>
				{row.kind === "service" && !compact ? (
					<>
						<StatusDot
							status={row.service.status}
							runtime={row.service.runtime ?? undefined}
						/>
						<span className="sr-only">{status}</span>
					</>
				) : null}
			</SidebarMenuButton>
			{compact ? null : (
				<PinButton
					favorite={{
						kind: row.kind,
						targetId:
							row.kind === "project"
								? row.project.projectId
								: row.kind === "service"
									? row.service.id
									: (row.server?.serverId ?? LOCAL_SERVER_ID),
					}}
					name={row.name}
					className="absolute top-2 right-2 opacity-0 group-focus-within/favorite:opacity-100 group-hover/favorite:opacity-100"
				/>
			)}
		</SidebarMenuItem>
	);
}

/** The menu's contents. `compact` is the rail: icons on tiles, the groups
    folded away, the labels kept for assistive tech. */
export function MainMenu({
	compact = false,
	before,
}: {
	compact?: boolean;
	/** A row above the menu (the phone sheet's way back to the area). */
	before?: React.ReactNode;
}) {
	const pathname = usePathname();
	const permissions = usePermissions();
	const instanceAdmin = useIsInstanceAdmin();
	const tree = useNavigationTree();
	const projects = tree?.projects ?? [];
	const servers = tree?.servers ?? [];
	const favorites = useFavoriteRows();
	const [folded, setFolded] = useFolded();
	const busy = projects
		.flatMap((project) => project.environments)
		.flatMap((environment) => environment.services)
		.filter((service) =>
			["deploying", "queued"].includes(treeStatus(service)),
		).length;
	const items = visibleItems(orgNav, permissions);
	const settings = items.find((item) => item.url === "/settings");
	const openFavorite = favorites.find((row) => isOpenFavorite(row, pathname));
	const projectsOpen = !compact && projects.length > 0 && !folded.projects;
	const serverCount = servers.length + (instanceAdmin ? 1 : 0);
	const showServers = permissions.server.read && serverCount > 0;
	const serversOpen = !compact && showServers && !folded.servers;
	const toggle = (id: string) =>
		setFolded((state) => ({ ...state, [id]: !state[id] }));

	// What the Projects and Servers rows carry at their end.
	const ends = (item: NavItem) => {
		if (item.url === PROJECTS_URL) {
			return [
				permissions.project.create ? (
					<Tooltip key="new">
						<NewProjectDialog
							trigger={
								<TooltipTrigger
									render={
										<button
											type="button"
											aria-label="New project"
											className={endButton}
										/>
									}
								>
									<AddIcon />
								</TooltipTrigger>
							}
						/>
						<TooltipContent side="right">New project</TooltipContent>
					</Tooltip>
				) : null,
				projects.length > 0 ? (
					<FoldButton
						key="fold"
						label="Projects"
						open={projectsOpen}
						onToggle={() => toggle("projects")}
					/>
				) : null,
			];
		}
		if (item.url === SERVERS_URL && showServers) {
			return [
				<FoldButton
					key="fold"
					label="Servers"
					open={serversOpen}
					onToggle={() => toggle("servers")}
				/>,
			];
		}
		return undefined;
	};

	// The row of the open area: on a tile, unless the page is listed (and
	// marked) further down, where its row only reads stronger.
	const stateOf = (item: NavItem) => {
		const state = sidebarState(pathname, item);
		if (state !== "ancestor") return state;
		const listed =
			openFavorite !== undefined ||
			(item.url === PROJECTS_URL ? projectsOpen : serversOpen);
		return listed ? "ancestor" : "current";
	};

	return (
		<div className="relative isolate flex min-h-0 flex-1 flex-col">
			<RowSlide />
			<div className="no-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-3">
				{before}
				<SidebarMenu>
					{items
						.filter((item) => item.url !== "/settings")
						.map((item) => (
							<MainRow
								key={item.url}
								item={item}
								state={stateOf(item)}
								compact={compact}
								end={ends(item)}
								below={
									item.url === PROJECTS_URL && projectsOpen ? (
										<ProjectTree projects={projects} />
									) : item.url === SERVERS_URL && serversOpen ? (
										<ServerList servers={servers} withHost={instanceAdmin} />
									) : null
								}
							>
								{item.url === "/activity" && busy > 0 ? (
									compact ? (
										<span
											role="status"
											aria-label={`${busy} deploying`}
											className="pointer-events-none absolute top-2 left-7 size-1.5 animate-pulse rounded-full bg-info motion-reduce:animate-none"
										/>
									) : (
										<span
											role="status"
											aria-label={`${busy} deploying`}
											className="pointer-events-none absolute top-2.5 right-2 flex h-5 items-center gap-1.5 text-muted-foreground text-xs tabular-nums"
										>
											<span className="size-1.5 animate-pulse rounded-full bg-info motion-reduce:animate-none" />
											{busy}
										</span>
									)
								) : null}
							</MainRow>
						))}
				</SidebarMenu>
				{favorites.length > 0 ? (
					<section aria-label="Favorites" className="flex flex-col">
						{compact ? (
							<div aria-hidden className="flex h-8 items-center">
								<span className="h-px w-10 bg-foreground/10" />
							</div>
						) : (
							<GroupHeading label="Favorites" />
						)}
						<SidebarMenu className="pt-1">
							{favorites.map((row) => (
								<FavoriteRow
									key={row.key}
									row={row}
									open={row === openFavorite}
									compact={compact}
								/>
							))}
						</SidebarMenu>
					</section>
				) : null}
			</div>
			<div className="flex flex-col gap-1 p-3">
				<SidebarMenu>
					{settings ? (
						<MainRow
							item={settings}
							state={sidebarState(pathname, settings)}
							compact={compact}
						/>
					) : null}
					{compact ? null : (
						<MainRow
							item={WHATS_NEW}
							state={sidebarState(pathname, WHATS_NEW)}
							compact={false}
						/>
					)}
				</SidebarMenu>
			</div>
		</div>
	);
}
