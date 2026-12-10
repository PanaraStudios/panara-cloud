import {
	activeTab,
	defaultEnvironmentOf,
	environmentUrl,
	isServiceKind,
	LOCAL_SERVER_ID,
	navLevel,
	type ServiceKind,
	serverUrl,
	serviceUrl,
} from "./navigation.ts";

// The second sidebar's rules (docs/design.md, "Structure"): which areas have
// a section menu, which of its rows is open for a path, and which pinned
// favourites the main menu lists. Pure, so they are tested on their own.

/** Whether the area a path is in has its own menu in a second sidebar. Home,
    the lists of projects and servers, What's new and first-run setup have
    none: the main menu shows in full there. Known from the path alone, so
    the layout is right on the first paint. */
export const hasSectionMenu = (pathname: string) =>
	navLevel(pathname).level !== "org";

export type SectionRowLike = {
	href: string;
	children?: readonly SectionRowLike[];
};

/** The open row for a path: the one whose URL is the longest prefix of it,
    so a page under a row (a deployment, "Add domain") keeps it. A row with
    children that matches by itself opens its first child, the way its page
    opens its first section. `parent` is the row holding the open child. */
export function openRows<T extends SectionRowLike>(
	pathname: string,
	rows: readonly T[],
): { current?: T; parent?: T } {
	const flat: { row: T; parent?: T }[] = [];
	for (const row of rows) {
		flat.push({ row });
		for (const child of row.children ?? []) {
			flat.push({ row: child as T, parent: row });
		}
	}
	const match = activeTab(
		pathname,
		flat.map((entry) => ({ ...entry, href: entry.row.href })),
	);
	if (!match) return {};
	if (match.parent) return { current: match.row, parent: match.parent };
	const first = match.row.children?.[0];
	return first
		? { current: first as T, parent: match.row }
		: { current: match.row };
}

/** Whether a row's children show: the row holding the open one does unless
    it was folded by hand; any other row only when opened by hand. */
export const isExpanded = (
	href: string,
	parentHref: string | undefined,
	toggled: Readonly<Record<string, boolean>>,
) => toggled[href] ?? href === parentHref;

/* Favourites */

export type FavoriteKind = "project" | "service" | "server";
export type Favorite = { kind: FavoriteKind; targetId: string };

export const favoriteKey = (favorite: Favorite) =>
	`${favorite.kind}:${favorite.targetId}`;

type TreeServiceLike = { id: string; type: string; name: string };
type TreeEnvironmentLike = {
	environmentId: string;
	isDefault: boolean;
	services: readonly TreeServiceLike[];
};
type TreeProjectLike = {
	projectId: string;
	name: string;
	environments: readonly TreeEnvironmentLike[];
};
type TreeServerLike = { serverId: string; name: string };

export type FavoriteRow<
	P extends TreeProjectLike,
	S extends TreeServiceLike,
	V extends TreeServerLike,
> =
	| { kind: "project"; key: string; name: string; href: string; project: P }
	| {
			kind: "service";
			key: string;
			name: string;
			href: string;
			service: S & { type: ServiceKind };
			project: P;
	  }
	| {
			kind: "server";
			key: string;
			name: string;
			href: string;
			/** Null for the panel host. */
			server: V | null;
	  };

/** The pinned things the menu can show, in the order pinned, each with its
    name and link from the navigation tree. A pin of something the tree
    doesn't hold (deleted, out of reach, the panel host for anyone but its
    administrator) is left out. */
export function favoriteRows<
	P extends TreeProjectLike,
	V extends TreeServerLike,
>(
	favorites: readonly Favorite[],
	tree: { projects: readonly P[]; servers: readonly V[] | null },
	{ hostName, withHost }: { hostName: string; withHost: boolean },
): FavoriteRow<P, P["environments"][number]["services"][number], V>[] {
	type Service = P["environments"][number]["services"][number];
	const rows: FavoriteRow<P, Service, V>[] = [];
	const seen = new Set<string>();
	for (const favorite of favorites) {
		const key = favoriteKey(favorite);
		if (seen.has(key)) continue;
		seen.add(key);
		if (favorite.kind === "project") {
			const project = tree.projects.find(
				(item) => item.projectId === favorite.targetId,
			);
			if (!project) continue;
			const environment = defaultEnvironmentOf(project.environments);
			rows.push({
				kind: "project",
				key,
				name: project.name,
				href: environment
					? environmentUrl(project.projectId, environment.environmentId)
					: `/projects/${project.projectId}/settings`,
				project,
			});
		} else if (favorite.kind === "service") {
			for (const project of tree.projects) {
				for (const environment of project.environments) {
					const service = environment.services.find(
						(item) => item.id === favorite.targetId,
					) as Service | undefined;
					if (!service || !isServiceKind(service.type)) continue;
					rows.push({
						kind: "service",
						key,
						name: service.name,
						href: serviceUrl({
							projectId: project.projectId,
							environmentId: environment.environmentId,
							kind: service.type,
							id: service.id,
						}),
						service: service as Service & { type: ServiceKind },
						project,
					});
				}
			}
		} else if (favorite.targetId === LOCAL_SERVER_ID) {
			if (withHost) {
				rows.push({
					kind: "server",
					key,
					name: hostName,
					href: serverUrl(LOCAL_SERVER_ID),
					server: null,
				});
			}
		} else {
			const server = tree.servers?.find(
				(item) => item.serverId === favorite.targetId,
			);
			if (server) {
				rows.push({
					kind: "server",
					key,
					name: server.name,
					href: serverUrl(server.serverId),
					server,
				});
			}
		}
	}
	return rows;
}
