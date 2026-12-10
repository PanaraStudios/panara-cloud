import { ConvexError, type Infer, v } from "convex/values";
import { mutation, type QueryCtx, query } from "./_generated/server";
import { isInstanceAdministrator } from "./infra/access";
import { requireCaller } from "./lib/access";
import {
	type Access,
	canAccessProject,
	canAccessService,
	findService,
	hasPermission,
	resolvePermissions,
} from "./lib/permissions";
import { favoriteKind } from "./tables/favorites";

// The sidebar's Favorites: projects, services and servers a person pinned,
// in the order pinned. Each person reads and writes only their own rows, in
// an organization they belong to.

export const MAX_FAVORITES = 20;
const LOCAL_SERVER_ID = "local";

type Kind = Infer<typeof favoriteKind>;

// Whether the pinned thing still exists in this organization and the caller
// may open it, by the same rules as the sidebar's own lists.
const reachable = async (
	ctx: QueryCtx,
	access: Access,
	organizationId: string,
	kind: Kind,
	targetId: string,
): Promise<boolean> => {
	if (kind === "project") {
		const id = ctx.db.normalizeId("projects", targetId);
		const project = id ? await ctx.db.get("projects", id) : null;
		return (
			!!project &&
			project.organizationId === organizationId &&
			canAccessProject(access, project._id)
		);
	}
	if (kind === "service") {
		const service = await findService(ctx, targetId);
		return (
			!!service &&
			service.row.organizationId === organizationId &&
			canAccessService(access, service.row._id)
		);
	}
	if (!hasPermission(access, "server", "read")) return false;
	if (targetId === LOCAL_SERVER_ID) {
		return await isInstanceAdministrator(ctx, await requireCaller(ctx));
	}
	const id = ctx.db.normalizeId("servers", targetId);
	const server = id ? await ctx.db.get("servers", id) : null;
	return !!server && server.organizationId === organizationId;
};

const ownRows = (ctx: QueryCtx, organizationId: string, userId: string) =>
	ctx.db
		.query("favorites")
		.withIndex("by_organizationId_and_userId", (q) =>
			q.eq("organizationId", organizationId).eq("userId", userId),
		)
		// The cap keeps a person under it; the margin is for rows written
		// before a target went away.
		.take(MAX_FAVORITES * 2);

/** The caller's favourites in this organization, oldest pin first, without
    the ones that point at something gone or out of reach. */
export const list = query({
	args: { organizationId: v.string() },
	handler: async (ctx, { organizationId }) => {
		const access = await resolvePermissions(ctx, organizationId);
		const rows = await ownRows(ctx, organizationId, access.userId);
		const shown: { kind: Kind; targetId: string }[] = [];
		for (const row of rows) {
			if (await reachable(ctx, access, organizationId, row.kind, row.targetId))
				shown.push({ kind: row.kind, targetId: row.targetId });
		}
		return shown;
	},
});

export const pin = mutation({
	args: {
		organizationId: v.string(),
		kind: favoriteKind,
		targetId: v.string(),
	},
	handler: async (ctx, { organizationId, kind, targetId }) => {
		const access = await resolvePermissions(ctx, organizationId);
		if (!(await reachable(ctx, access, organizationId, kind, targetId))) {
			throw new ConvexError("There is nothing to pin here that you can open");
		}
		const rows = await ownRows(ctx, organizationId, access.userId);
		if (rows.some((row) => row.kind === kind && row.targetId === targetId)) {
			return null;
		}
		let count = rows.length;
		if (count >= MAX_FAVORITES) {
			// Pins of things that went away don't count against the cap.
			for (const row of rows) {
				if (
					!(await reachable(
						ctx,
						access,
						organizationId,
						row.kind,
						row.targetId,
					))
				) {
					await ctx.db.delete("favorites", row._id);
					count--;
				}
			}
		}
		if (count >= MAX_FAVORITES) {
			throw new ConvexError(
				`You can pin up to ${MAX_FAVORITES} favorites. Unpin one first.`,
			);
		}
		await ctx.db.insert("favorites", {
			organizationId,
			userId: access.userId,
			kind,
			targetId,
		});
		return null;
	},
});

export const unpin = mutation({
	args: {
		organizationId: v.string(),
		kind: favoriteKind,
		targetId: v.string(),
	},
	handler: async (ctx, { organizationId, kind, targetId }) => {
		const access = await resolvePermissions(ctx, organizationId);
		for (const row of await ownRows(ctx, organizationId, access.userId)) {
			if (row.kind === kind && row.targetId === targetId) {
				await ctx.db.delete("favorites", row._id);
			}
		}
		return null;
	},
});
