import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, query } from "./_generated/server";
import { requireMember, requireUserId } from "./lib/access";
import { type AuditActor, recordAudit, userActor } from "./lib/audit";
import { isAuditAction } from "./lib/auditActions";
import { auditActorType, auditDetails, auditOutcome } from "./tables/security";

export const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH = 200;
// Batches one cron run may chain; a larger backlog waits for the next run.
const MAX_PRUNE_ROUNDS = 50;
const MAX_PAGE = 500;

// Events from the auth endpoints (lib/authSecurity.ts), which run outside
// any Convex identity: the actor comes from the Better Auth session.
export const record = internalMutation({
	args: {
		action: v.string(),
		organizationId: v.optional(v.string()),
		accountUserId: v.optional(v.string()),
		actor: v.object({
			type: auditActorType,
			userId: v.optional(v.string()),
			email: v.optional(v.string()),
		}),
		target: v.optional(
			v.object({
				type: v.string(),
				id: v.optional(v.string()),
				name: v.optional(v.string()),
			}),
		),
		outcome: v.optional(auditOutcome),
		details: v.optional(auditDetails),
		ip: v.optional(v.string()),
		userAgent: v.optional(v.string()),
	},
	returns: v.null(),
	handler: async (ctx, { action, actor, ...event }) => {
		if (!isAuditAction(action)) {
			throw new ConvexError(`Unknown audit action ${action}`);
		}
		const resolved: AuditActor =
			actor.type === "user" && actor.userId
				? await userActor(ctx, actor.userId)
				: actor.type === "anonymous"
					? { type: "anonymous", email: actor.email }
					: { type: "system" };
		await recordAudit(ctx, { ...event, action, actor: resolved });
		return null;
	},
});

const auditFilters = {
	actorUserId: v.optional(v.string()),
	action: v.optional(v.string()),
	from: v.optional(v.number()),
	to: v.optional(v.number()),
};

// The organization's audit log, newest first, for owners and admins. Each
// filter combination reads one index range.
export const list = query({
	args: {
		organizationId: v.string(),
		paginationOpts: paginationOptsValidator,
		...auditFilters,
	},
	handler: async (
		ctx,
		{ organizationId, paginationOpts, actorUserId, action, from, to },
	) => {
		await requireUserId(ctx);
		await requireMember(ctx, organizationId, "admin");
		if (paginationOpts.numItems > MAX_PAGE) {
			throw new ConvexError(`At most ${MAX_PAGE} events per page`);
		}
		const lower = from ?? 0;
		const upper = to ?? Number.MAX_SAFE_INTEGER;
		const events = ctx.db.query("auditEvents");
		const ranged =
			actorUserId !== undefined && action !== undefined
				? events.withIndex(
						"by_organizationId_and_actorUserId_and_action_and_at",
						(q) =>
							q
								.eq("organizationId", organizationId)
								.eq("actorUserId", actorUserId)
								.eq("action", action)
								.gte("at", lower)
								.lte("at", upper),
					)
				: actorUserId !== undefined
					? events.withIndex("by_organizationId_and_actorUserId_and_at", (q) =>
							q
								.eq("organizationId", organizationId)
								.eq("actorUserId", actorUserId)
								.gte("at", lower)
								.lte("at", upper),
						)
					: action !== undefined
						? events.withIndex("by_organizationId_and_action_and_at", (q) =>
								q
									.eq("organizationId", organizationId)
									.eq("action", action)
									.gte("at", lower)
									.lte("at", upper),
							)
						: events.withIndex("by_organizationId_and_at", (q) =>
								q
									.eq("organizationId", organizationId)
									.gte("at", lower)
									.lte("at", upper),
							);
		return await ranged.order("desc").paginate(paginationOpts);
	},
});

// The signed-in user's own account events (sign-ins, password, 2FA,
// passkeys, sessions, step-ups), for Account → Security.
export const mine = query({
	args: { paginationOpts: paginationOptsValidator },
	handler: async (ctx, { paginationOpts }) => {
		const userId = await requireUserId(ctx);
		if (paginationOpts.numItems > MAX_PAGE) {
			throw new ConvexError(`At most ${MAX_PAGE} events per page`);
		}
		return await ctx.db
			.query("auditEvents")
			.withIndex("by_accountUserId_and_at", (q) =>
				q.eq("accountUserId", userId),
			)
			.order("desc")
			.paginate(paginationOpts);
	},
});

export const prune = internalMutation({
	args: { round: v.optional(v.number()) },
	returns: v.null(),
	handler: async (ctx, { round = 0 }) => {
		const old = await ctx.db
			.query("auditEvents")
			.withIndex("by_at", (q) => q.lt("at", Date.now() - AUDIT_RETENTION_MS))
			.take(PRUNE_BATCH);
		for (const event of old) await ctx.db.delete("auditEvents", event._id);
		if (old.length === PRUNE_BATCH && round + 1 < MAX_PRUNE_ROUNDS) {
			await ctx.scheduler.runAfter(0, internal.audit.prune, {
				round: round + 1,
			});
		}
		return null;
	},
});
