"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useMemo } from "react";
import { toast } from "sonner";
import { PinIcon, PinnedIcon } from "@/components/glyphs";
import { LOCAL_SERVER_NAME } from "@/components/servers/use-server";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { errorMessage } from "@/lib/auth/errors";
import { useNavigationTree } from "@/lib/navigation-tree";
import { useIsInstanceAdmin, useOrganization } from "@/lib/organization";
import { type Favorite, favoriteKey, favoriteRows } from "@/lib/section-nav";
import { cn } from "@/lib/utils";

// The main menu's Favorites: what this person pinned in this organization,
// kept by the backend (favorites.ts) so it follows them to any browser.

function useFavoriteList() {
	const { active } = useOrganization();
	const { isAuthenticated } = useConvexAuth();
	return useQuery(
		api.favorites.list,
		isAuthenticated ? { organizationId: active.id } : "skip",
	);
}

/** The pinned rows the navigation tree can show, in the order pinned. */
export function useFavoriteRows() {
	const favorites = useFavoriteList();
	const tree = useNavigationTree();
	const withHost = useIsInstanceAdmin();
	return useMemo(
		() =>
			favorites && tree
				? favoriteRows(favorites, tree, {
						hostName: LOCAL_SERVER_NAME,
						withHost,
					})
				: [],
		[favorites, tree, withHost],
	);
}

export type FavoriteRowData = ReturnType<typeof useFavoriteRows>[number];

function usePinning() {
	const { active } = useOrganization();
	const favorites = useFavoriteList();
	const pin = useMutation(api.favorites.pin).withOptimisticUpdate(
		(store, args) => {
			const query = { organizationId: args.organizationId };
			const current = store.getQuery(api.favorites.list, query);
			if (current) {
				store.setQuery(api.favorites.list, query, [
					...current,
					{ kind: args.kind, targetId: args.targetId },
				]);
			}
		},
	);
	const unpin = useMutation(api.favorites.unpin).withOptimisticUpdate(
		(store, args) => {
			const query = { organizationId: args.organizationId };
			const current = store.getQuery(api.favorites.list, query);
			if (current) {
				store.setQuery(
					api.favorites.list,
					query,
					current.filter(
						(item) =>
							item.kind !== args.kind || item.targetId !== args.targetId,
					),
				);
			}
		},
	);
	const pinned = useMemo(
		() => new Set((favorites ?? []).map(favoriteKey)),
		[favorites],
	);
	return {
		ready: favorites !== undefined,
		isPinned: (favorite: Favorite) => pinned.has(favoriteKey(favorite)),
		toggle: (favorite: Favorite, on: boolean) => {
			const args = { organizationId: active.id, ...favorite };
			(on ? pin(args) : unpin(args)).catch((error: unknown) =>
				toast.error(errorMessage(error)),
			);
		},
	};
}

/** The pin at the end of a project, service or server row: shown on hover
    and on keyboard focus, always on a touch screen, filled once pinned. */
export function PinButton({
	favorite,
	name,
	className,
}: {
	favorite: Favorite;
	name: string;
	className?: string;
}) {
	const { ready, isPinned, toggle } = usePinning();
	if (!ready) return null;
	const pinned = isPinned(favorite);
	const label = pinned
		? `Unpin ${name} from favorites`
		: `Pin ${name} to favorites`;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<button
						type="button"
						aria-label={label}
						aria-pressed={pinned}
						data-pin
						className={cn(
							"flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden ring-sidebar-ring transition-[color,background-color,opacity] hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 pointer-coarse:opacity-100 [&>svg]:size-3.5",
							pinned && "text-foreground",
							className,
						)}
						onClick={(event) => {
							event.preventDefault();
							event.stopPropagation();
							toggle(favorite, !pinned);
						}}
					/>
				}
			>
				{pinned ? <PinnedIcon /> : <PinIcon />}
			</TooltipTrigger>
			<TooltipContent side="right">
				{pinned ? "Unpin from favorites" : "Pin to favorites"}
			</TooltipContent>
		</Tooltip>
	);
}
