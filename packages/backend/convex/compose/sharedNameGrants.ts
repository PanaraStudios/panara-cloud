import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { currentSharedNames } from "../lib/sharedNames";

const BATCH = 50;

// Records, for every compose service there is when 0.2.2 is installed, the
// names it answers to on its server's shared network, so the check of
// lib/sharedNames.ts leaves the stacks deployed before it as they are.
export const grant = internalMutation({
	args: { cursor: v.union(v.string(), v.null()) },
	handler: async (ctx, { cursor }) => {
		const page = await ctx.db
			.query("compose")
			.paginate({ cursor, numItems: BATCH });
		for (const compose of page.page) {
			const existing = await ctx.db
				.query("composeSharedNameGrants")
				.withIndex("by_composeId", (q) => q.eq("composeId", compose._id))
				.first();
			if (existing) continue;
			const names = await currentSharedNames(ctx, compose);
			if (names.length === 0) continue;
			await ctx.db.insert("composeSharedNameGrants", {
				organizationId: compose.organizationId,
				composeId: compose._id,
				serverId: compose.serverId,
				names,
			});
		}
		if (!page.isDone) {
			await ctx.scheduler.runAfter(0, internal.compose.sharedNameGrants.grant, {
				cursor: page.continueCursor,
			});
		}
	},
});

export const grantExistingSharedNames = async (ctx: MutationCtx) => {
	await ctx.scheduler.runAfter(0, internal.compose.sharedNameGrants.grant, {
		cursor: null,
	});
};

export const removeSharedNameGrant = async (
	ctx: MutationCtx,
	composeId: Id<"compose">,
) => {
	const row = await ctx.db
		.query("composeSharedNameGrants")
		.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
		.first();
	if (row) await ctx.db.delete("composeSharedNameGrants", row._id);
};
