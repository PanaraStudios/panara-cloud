import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { deleteSecret } from "../lib/secrets";
import {
	closeLiveSession,
	MONITORING_TOKEN_KIND,
	SANDBOX_ENV_KIND,
} from "./lib";

const BATCH = 200;

export const deleteLogins = async (
	ctx: MutationCtx,
	liveSessionId: Id<"liveSessions">,
) => {
	const logins = await ctx.db
		.query("liveSessionLogins")
		.withIndex("by_liveSessionId", (q) => q.eq("liveSessionId", liveSessionId))
		.take(10);
	for (const login of logins)
		await ctx.db.delete("liveSessionLogins", login._id);
	const keys = await ctx.db
		.query("liveSessionKeys")
		.withIndex("by_liveSessionId", (q) => q.eq("liveSessionId", liveSessionId))
		.take(10);
	for (const key of keys) await ctx.db.delete("liveSessionKeys", key._id);
};
const KEEP_CLOSED_MS = 24 * 60 * 60 * 1000;

export const expireSessions = internalMutation({
	args: {},
	handler: async (ctx) => {
		const now = Date.now();
		const stale = await ctx.db
			.query("liveSessions")
			.withIndex("by_status_and_connectBy", (q) =>
				q.eq("status", "pending").lt("connectBy", now),
			)
			.take(BATCH);
		for (const session of stale) {
			await closeLiveSession(ctx, session._id, {
				closedAt: now,
				closeReason: "expired",
			});
		}
		const old = await ctx.db
			.query("liveSessions")
			.withIndex("by_closedAt", (q) => q.lt("closedAt", now - KEEP_CLOSED_MS))
			.take(BATCH);
		for (const session of old) {
			if (session.closedAt !== undefined) {
				await deleteLogins(ctx, session._id);
				await ctx.db.delete("liveSessions", session._id);
			}
		}
		if (stale.length === BATCH || old.length === BATCH) {
			await ctx.scheduler.runAfter(0, internal.live.cleanup.expireSessions, {});
		}
	},
});

// Call when a server is deleted: drops its sandboxes, monitoring and access
// log settings, and ends its sessions. The host itself is gone, so no jobs.
export const removeForServer = internalMutation({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const sandboxes = await ctx.db
			.query("sandboxes")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.take(BATCH);
		for (const sandbox of sandboxes) {
			await deleteSecret(ctx, SANDBOX_ENV_KIND, sandbox._id);
			await ctx.db.delete("sandboxes", sandbox._id);
		}
		const monitoring = await ctx.db
			.query("monitoringConfigs")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.unique();
		if (monitoring) {
			await deleteSecret(ctx, MONITORING_TOKEN_KIND, monitoring._id);
			await ctx.db.delete("monitoringConfigs", monitoring._id);
		}
		const accessLog = await ctx.db
			.query("accessLogSettings")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.unique();
		if (accessLog) await ctx.db.delete("accessLogSettings", accessLog._id);
		if (sandboxes.length === BATCH) {
			await ctx.scheduler.runAfter(0, internal.live.cleanup.removeForServer, {
				serverId,
			});
		}
	},
});
