import { defineTable } from "convex/server";
import { type Infer, v } from "convex/values";

export const auditOutcome = v.union(
	v.literal("success"),
	v.literal("denied"),
	v.literal("failed"),
);

export const auditActorType = v.union(
	v.literal("user"),
	v.literal("apiKey"),
	v.literal("agent"),
	v.literal("system"),
	// A sign-in attempt nobody is signed in for yet; actorEmail is the
	// address that was typed.
	v.literal("anonymous"),
);

// Names, counts and flags only: never passwords, tokens, keys or env values.
export const auditDetails = v.record(
	v.string(),
	v.union(v.string(), v.number(), v.boolean()),
);

export const stepUpMethod = v.union(
	v.literal("password"),
	v.literal("passkey"),
	v.literal("totp"),
);

export type AuditOutcome = Infer<typeof auditOutcome>;
export type AuditActorType = Infer<typeof auditActorType>;
export type AuditDetails = Infer<typeof auditDetails>;
export type StepUpMethod = Infer<typeof stepUpMethod>;

export const securityTables = {
	// Who did what (lib/audit.ts). Names are snapshots taken when the event
	// happened, so the log still reads after a rename or deletion. Pruned
	// after AUDIT_RETENTION_MS (audit.ts).
	auditEvents: defineTable({
		at: v.number(),
		organizationId: v.optional(v.string()),
		// The account an account-level event (sign-in, password, 2FA,
		// passkeys, sessions) is about; its owner sees it under Account.
		accountUserId: v.optional(v.string()),
		actorType: auditActorType,
		actorUserId: v.optional(v.string()),
		actorName: v.optional(v.string()),
		actorEmail: v.optional(v.string()),
		action: v.string(),
		targetType: v.optional(v.string()),
		targetId: v.optional(v.string()),
		targetName: v.optional(v.string()),
		outcome: auditOutcome,
		// Only known for requests through the web app's /api/auth proxy.
		ip: v.optional(v.string()),
		userAgent: v.optional(v.string()),
		details: v.optional(auditDetails),
	})
		.index("by_organizationId_and_at", ["organizationId", "at"])
		.index("by_organizationId_and_actorUserId_and_at", [
			"organizationId",
			"actorUserId",
			"at",
		])
		.index("by_organizationId_and_action_and_at", [
			"organizationId",
			"action",
			"at",
		])
		.index("by_organizationId_and_actorUserId_and_action_and_at", [
			"organizationId",
			"actorUserId",
			"action",
			"at",
		])
		.index("by_accountUserId_and_at", ["accountUserId", "at"])
		.index("by_at", ["at"]),

	// A confirmed identity (password, passkey or TOTP) for one Better Auth
	// session in one organization, until expiresAt (lib/stepUp.ts). Without
	// organizationId it was confirmed from the account page and only counts
	// for account changes.
	stepUpGrants: defineTable({
		sessionId: v.string(),
		userId: v.string(),
		organizationId: v.optional(v.string()),
		method: stepUpMethod,
		expiresAt: v.number(),
	})
		.index("by_sessionId_and_organizationId", ["sessionId", "organizationId"])
		.index("by_organizationId", ["organizationId"])
		.index("by_expiresAt", ["expiresAt"]),

	// A session that started with a credential check (password, passkey,
	// password and second factor), written by the sign-in endpoints
	// (lib/authSecurity.ts). Sessions Better Auth makes otherwise (email
	// verification's sign-in, rotation after a 2FA or password change) have
	// none, so only these count as "signed in within the last 5 minutes".
	signInProofs: defineTable({
		sessionId: v.string(),
		userId: v.string(),
		method: v.string(),
		provedAt: v.number(),
		expiresAt: v.number(),
	})
		.index("by_sessionId", ["sessionId"])
		.index("by_expiresAt", ["expiresAt"]),

	// Authenticator codes already accepted (or tried) for a user, as a hash,
	// until the code's window has passed: a code works once
	// (lib/authSecurity.ts).
	totpCodeUses: defineTable({
		userId: v.string(),
		codeHash: v.string(),
		expiresAt: v.number(),
	})
		.index("by_userId_and_codeHash", ["userId", "codeHash"])
		.index("by_expiresAt", ["expiresAt"]),

	// The sign-in a terminal or file-browser stream was opened from, so
	// signing out or revoking that sign-in ends it (live/revoke.ts).
	liveSessionLogins: defineTable({
		liveSessionId: v.id("liveSessions"),
		authSessionId: v.string(),
		userId: v.string(),
	})
		.index("by_authSessionId", ["authSessionId"])
		.index("by_userId", ["userId"])
		.index("by_liveSessionId", ["liveSessionId"]),

	// An organization's security settings; no row means the defaults (off).
	organizationSecurity: defineTable({
		organizationId: v.string(),
		requireStepUp: v.boolean(),
	}).index("by_organizationId", ["organizationId"]),
	// The instance's root organization (infra/access.ts), pinned the first
	// time a write needs it, so creating, joining or leaving organizations
	// never moves it. One row.
	instanceRoot: defineTable({
		organizationId: v.string(),
		pinnedAt: v.number(),
	}),
};
