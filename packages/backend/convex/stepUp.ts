import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { recordAudit, userActor } from "./lib/audit";
import {
	hasAccountStepUp as accountStepUp,
	findGrant,
	hasRecentStepUp,
	STEP_UP_WINDOW_MS,
	signedInRecently,
	stepUpEnabled,
} from "./lib/stepUp";
import { stepUpMethod } from "./tables/security";

const PRUNE_BATCH = 200;

const requestInfo = {
	ip: v.optional(v.string()),
	userAgent: v.optional(v.string()),
};

// Called by the auth endpoints once the password, passkey or code checked
// out (lib/stepUpAuth.ts). The session is the one the browser presented.
export const grant = internalMutation({
	args: {
		sessionId: v.string(),
		userId: v.string(),
		organizationId: v.optional(v.string()),
		method: stepUpMethod,
		...requestInfo,
	},
	returns: v.object({ expiresAt: v.number() }),
	handler: async (
		ctx,
		{ sessionId, userId, organizationId, method, ...request },
	) => {
		if (organizationId !== undefined) {
			const membership = await ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", organizationId).eq("userId", userId),
				)
				.unique();
			if (!membership || membership.deactivated) {
				throw new ConvexError("Not a member of this organization");
			}
		}
		const expiresAt = Date.now() + STEP_UP_WINDOW_MS;
		const existing = await findGrant(ctx, sessionId, organizationId);
		if (existing) {
			await ctx.db.patch("stepUpGrants", existing._id, {
				userId,
				method,
				expiresAt,
			});
		} else {
			await ctx.db.insert("stepUpGrants", {
				sessionId,
				userId,
				organizationId,
				method,
				expiresAt,
			});
		}
		await recordAudit(ctx, {
			action: "auth.step_up",
			organizationId,
			accountUserId: userId,
			actor: await userActor(ctx, userId),
			details: { method },
			...request,
		});
		return { expiresAt };
	},
});

export const recordFailure = internalMutation({
	args: {
		userId: v.string(),
		organizationId: v.optional(v.string()),
		method: stepUpMethod,
		reason: v.string(),
		...requestInfo,
	},
	returns: v.null(),
	handler: async (
		ctx,
		{ userId, organizationId, method, reason, ...request },
	) => {
		await recordAudit(ctx, {
			action: "auth.step_up",
			organizationId,
			accountUserId: userId,
			actor: await userActor(ctx, userId),
			outcome: "failed",
			details: { method, reason },
			...request,
		});
		return null;
	},
});

// requireRecentStepUp for the organization endpoints of Better Auth, which
// know the session from its cookie instead of a Convex identity.
export const allowed = internalQuery({
	args: {
		organizationId: v.string(),
		sessionId: v.string(),
		userId: v.string(),
	},
	returns: v.boolean(),
	handler: async (ctx, { organizationId, sessionId, userId }) =>
		!(await stepUpEnabled(ctx, organizationId)) ||
		(await hasRecentStepUp(ctx, { sessionId, userId }, organizationId)) ||
		(await signedInRecently(ctx, { sessionId, userId })),
});

// Called by the sign-in endpoints when a session starts with a credential
// check; see signInProofs.
export const recordSignIn = internalMutation({
	args: { sessionId: v.string(), userId: v.string(), method: v.string() },
	returns: v.null(),
	handler: async (ctx, { sessionId, userId, method }) => {
		const now = Date.now();
		await ctx.db.insert("signInProofs", {
			sessionId,
			userId,
			method,
			provedAt: now,
			expiresAt: now + STEP_UP_WINDOW_MS,
		});
		return null;
	},
});

// Account changes through the auth endpoints (change email, remove a
// passkey): a credential sign-in from the last 5 minutes or a step-up.
export const accountConfirmed = internalQuery({
	args: { sessionId: v.string(), userId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, { sessionId, userId }) =>
		(await signedInRecently(ctx, { sessionId, userId })) ||
		(await accountStepUp(ctx, sessionId, userId)),
});

// Codes stay valid for one 30-second step either side of now; kept a step
// longer so clock skew can't bring one back.
const TOTP_CODE_LIFETIME_MS = 120_000;

// Marks an authenticator code as used by this account; false when it
// already was within its lifetime, so the same code can't confirm twice.
export const claimTotpCode = internalMutation({
	args: { userId: v.string(), codeHash: v.string() },
	returns: v.boolean(),
	handler: async (ctx, { userId, codeHash }) => {
		const now = Date.now();
		const used = await ctx.db
			.query("totpCodeUses")
			.withIndex("by_userId_and_codeHash", (q) =>
				q.eq("userId", userId).eq("codeHash", codeHash),
			)
			.take(5);
		if (used.some((row) => row.expiresAt > now)) return false;
		await ctx.db.insert("totpCodeUses", {
			userId,
			codeHash,
			expiresAt: now + TOTP_CODE_LIFETIME_MS,
		});
		return true;
	},
});

export const prune = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const now = Date.now();
		const expired = await ctx.db
			.query("stepUpGrants")
			.withIndex("by_expiresAt", (q) => q.lt("expiresAt", now))
			.take(PRUNE_BATCH);
		for (const grant of expired) await ctx.db.delete("stepUpGrants", grant._id);
		const proofs = await ctx.db
			.query("signInProofs")
			.withIndex("by_expiresAt", (q) => q.lt("expiresAt", now))
			.take(PRUNE_BATCH);
		for (const proof of proofs) await ctx.db.delete("signInProofs", proof._id);
		const codes = await ctx.db
			.query("totpCodeUses")
			.withIndex("by_expiresAt", (q) => q.lt("expiresAt", now))
			.take(PRUNE_BATCH);
		for (const code of codes) await ctx.db.delete("totpCodeUses", code._id);
		if (
			expired.length === PRUNE_BATCH ||
			proofs.length === PRUNE_BATCH ||
			codes.length === PRUNE_BATCH
		) {
			await ctx.scheduler.runAfter(0, internal.stepUp.prune, {});
		}
		return null;
	},
});
