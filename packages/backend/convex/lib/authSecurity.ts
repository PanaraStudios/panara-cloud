import type { GenericCtx } from "@convex-dev/better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	getSessionFromCtx,
	isAPIError,
	sensitiveSessionMiddleware,
} from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth/types";
import { ConvexError } from "convex/values";
import { components, internal } from "../_generated/api";
import type { DataModel } from "../_generated/dataModel";
import {
	failedSignInAudit,
	limitStepUp,
	limitTwoFactor,
	trustedClientIp,
} from "../authLimits";
import { isChangeEmailVerification } from "../authOptions";
import type {
	AuditDetails,
	AuditOutcome,
	StepUpMethod,
} from "../tables/security";
import type { AuditAction } from "./auditActions";
import {
	FRESH_SESSION_PATHS,
	RESET_LINK_WITHDRAWN,
	SESSION_NOT_FRESH,
} from "./authGuards";
import { sha256Hex } from "./crypto";
import { STEP_UP_MESSAGE, STEP_UP_REQUIRED } from "./stepUp";

type Ctx = GenericCtx<DataModel>;
type HookContext = Parameters<typeof getSessionFromCtx>[0];
type Writable = Extract<Ctx, { runMutation: unknown }>;

// Sent with /passkey/verify-authentication or /two-factor/verify-totp (or
// as `organizationId` to /step-up/password) to confirm the identity of the
// signed-in session instead of signing in: the organization id, or
// ACCOUNT_STEP_UP for account changes.
export const STEP_UP_HEADER = "x-panara-cloud-step-up";
export const ACCOUNT_STEP_UP = "account";

const STEP_UP_PATHS: Readonly<Record<string, StepUpMethod>> = {
	"/passkey/verify-authentication": "passkey",
	"/two-factor/verify-totp": "totp",
};

// Better Auth organization endpoints that add or remove people, change
// their role or delete the organization: the step-up of lib/stepUp.ts
// applies. The rest only read, act on the caller's own membership
// (accept, reject, leave, set-active), cancel an invitation, rename the
// organization or create a new one (instance administrator, no
// organization of its own yet).
export const DANGEROUS_ORGANIZATION_PATHS: ReadonlySet<string> = new Set([
	"/organization/invite-member",
	"/organization/remove-member",
	"/organization/update-member-role",
	"/organization/delete",
]);

const TWO_FACTOR_PATHS: ReadonlySet<string> = new Set([
	"/two-factor/verify-totp",
	"/two-factor/verify-backup-code",
	"/two-factor/verify-otp",
]);

// Who a second-factor check was for, as the before-hook verified it: the
// signed-in session's user, or the user of a pending sign-in whose signed
// cookie checked out. The after-hook decides from this, never from which
// cookies the request merely carried.
type TwoFactorAttempt = {
	sessionUserId?: string;
	twoFactorEnabledBefore?: boolean;
	pendingUserId?: string;
};
const twoFactorAttempts = new WeakMap<object, TwoFactorAttempt>();
const attemptKey = (context: HookContext): object | undefined =>
	context.request ?? context.headers;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isWritable = (ctx: Ctx): ctx is Writable => "runMutation" in ctx;

// Better Auth's dispatcher (api/dispatch.mjs) sets these for after-hooks;
// its types don't declare them.
const afterHook = (context: HookContext) =>
	context.context as unknown as {
		returned?: unknown;
		responseHeaders?: Headers;
	};

const text = (body: unknown, key: string): string | undefined => {
	if (!body || typeof body !== "object") return undefined;
	const value = (body as Record<string, unknown>)[key];
	return typeof value === "string" && value ? value : undefined;
};

const record = <T extends object>(value: unknown): T | undefined =>
	value && typeof value === "object" ? (value as T) : undefined;

export const requestInfo = (headers: Headers | undefined) => ({
	ip: trustedClientIp(headers) ?? undefined,
	userAgent: headers?.get("user-agent")?.slice(0, 300) || undefined,
});

const stepUpScope = (
	headers: Headers | undefined,
): { organizationId?: string } | null => {
	const value = headers?.get(STEP_UP_HEADER)?.trim();
	if (!value) return null;
	return value === ACCOUNT_STEP_UP
		? {}
		: { organizationId: value.slice(0, 128) };
};

type AuthEvent = {
	action: AuditAction;
	userId?: string;
	email?: string;
	organizationId?: string;
	account?: boolean;
	target?: { type: string; id?: string; name?: string };
	outcome?: AuditOutcome;
	details?: AuditDetails;
};

// Auth endpoints run as an HTTP action, so this is its own transaction. A
// failure is logged instead of failing the sign-in or change it describes.
export const recordAuthEvent = async (
	ctx: Ctx,
	headers: Headers | undefined,
	{ action, userId, email, organizationId, account, ...event }: AuthEvent,
) => {
	if (!isWritable(ctx)) return;
	if (action === "auth.sign_in_failed") {
		const budget = await failedSignInAudit(ctx, headers);
		if (budget === "skip") return;
		if (budget === "summarize") {
			await ctx.runMutation(internal.audit.record, {
				action,
				actor: { type: "anonymous" },
				outcome: "failed",
				details: {
					summary:
						"More failed sign-ins arrived this minute; they were not recorded one by one",
				},
				...requestInfo(headers),
			});
			return;
		}
	}
	// What was typed into a sign-in form is kept only when an account uses
	// that address; anything else could be a password typed in the wrong box.
	const typed = email && EMAIL.test(email) ? email.slice(0, 200) : undefined;
	const owner =
		!userId && typed
			? (
					await ctx.runQuery(components.betterAuth.users.findByEmail, {
						email: typed,
					})
				)?.userId
			: undefined;
	const accountUserId = account ? (userId ?? owner) : undefined;
	try {
		await ctx.runMutation(internal.audit.record, {
			action,
			organizationId,
			accountUserId,
			actor: userId
				? { type: "user", userId }
				: { type: "anonymous", email: owner ? typed : undefined },
			...event,
			...requestInfo(headers),
		});
	} catch (error) {
		console.error(`audit: could not record ${action}`, error);
	}
};

const errorCode = (returned: unknown) => {
	if (!isAPIError(returned)) return undefined;
	const body = record<{ code?: unknown }>(returned.body);
	return typeof body?.code === "string" ? body.code : returned.status;
};

// The account change goes ahead with a sign-in from the last 5 minutes, or
// with a step-up of this session (account page or any organization).
const requireFreshSession = async (ctx: Ctx, context: HookContext) => {
	const session = await getSessionFromCtx(context);
	if (!session) return;
	const confirmed = await ctx.runQuery(internal.stepUp.accountConfirmed, {
		sessionId: session.session.id,
		userId: session.user.id,
	});
	if (!confirmed) throw new APIError("FORBIDDEN", SESSION_NOT_FRESH);
};

const beginStepUp = async (
	ctx: Ctx,
	context: HookContext,
	method: StepUpMethod,
) => {
	const session = await getSessionFromCtx(context);
	if (!session) {
		throw new APIError("UNAUTHORIZED", {
			message: "Sign in first",
			code: "UNAUTHORIZED",
		});
	}
	// Codes are limited with every other second-factor check (beginTwoFactor).
	if (method === "passkey") await limitStepUp(ctx, session.user.id);
	if (method === "totp" && !session.user.twoFactorEnabled) {
		throw new APIError("BAD_REQUEST", {
			message: "Two-factor authentication isn't turned on for this account",
			code: "TOTP_NOT_ENABLED",
		});
	}
};

const pendingTwoFactor = async (context: HookContext) => {
	try {
		const cookie = context.context.createAuthCookie("two_factor");
		const identifier = await context.getSignedCookie(
			cookie.name,
			context.context.secret,
		);
		if (!identifier) return undefined;
		const pending =
			await context.context.internalAdapter.findVerificationValue(identifier);
		return pending?.value ? { identifier, userId: pending.value } : undefined;
	} catch {
		return undefined;
	}
};

const CODE_REUSED = {
	message: "That code was already used. Wait for the next one.",
	code: "INVALID_CODE",
} as const;

// Every second-factor check, with or without the step-up header: limited per
// account for a signed-in session, per verified pending sign-in otherwise
// (else per client address), and a code works once.
const beginTwoFactor = async (ctx: Ctx, context: HookContext) => {
	const attempt: TwoFactorAttempt = {};
	const session = await getSessionFromCtx(context);
	if (session) {
		attempt.sessionUserId = session.user.id;
		attempt.twoFactorEnabledBefore = session.user.twoFactorEnabled === true;
		await limitStepUp(ctx, session.user.id);
	} else {
		const pending = await pendingTwoFactor(context);
		attempt.pendingUserId = pending?.userId;
		await limitTwoFactor(
			ctx,
			pending
				? `2fa:${await sha256Hex(pending.identifier)}`
				: `2fa-ip:${trustedClientIp(context.headers) ?? "unknown"}`,
		);
	}
	const key = attemptKey(context);
	if (key) twoFactorAttempts.set(key, attempt);
	const userId = attempt.sessionUserId ?? attempt.pendingUserId;
	// Only a code Better Auth could accept is claimed, exactly as sent: a
	// padded or malformed one fails there and must not burn the real one.
	const code = text(context.body, "code");
	if (
		context.path === "/two-factor/verify-totp" &&
		userId &&
		code &&
		/^\d{6}$/.test(code)
	) {
		if (!isWritable(ctx)) throw new Error("Codes need a writable context");
		const unused = await ctx.runMutation(internal.stepUp.claimTotpCode, {
			userId,
			codeHash: await sha256Hex(`${userId}:${code}`),
		});
		if (!unused) throw new APIError("UNAUTHORIZED", CODE_REUSED);
	}
};

const requireOrganizationStepUp = async (ctx: Ctx, context: HookContext) => {
	const session = await getSessionFromCtx(context);
	if (!session) return;
	const organizationId =
		text(context.body, "organizationId") ??
		session.session.activeOrganizationId ??
		undefined;
	if (!organizationId) return;
	const allowed = await ctx.runQuery(internal.stepUp.allowed, {
		organizationId,
		sessionId: session.session.id,
		userId: session.user.id,
	});
	if (!allowed) {
		throw new APIError("FORBIDDEN", {
			message: STEP_UP_MESSAGE,
			code: STEP_UP_REQUIRED,
			organizationId,
		});
	}
};

// The organization endpoints that could move or delete the root
// organization, or create a new one (security.rootOrganizationGuard).
export const ROOT_ORGANIZATION_PATHS: ReadonlySet<string> = new Set([
	"/organization/create",
	"/organization/delete",
	"/organization/leave",
	"/organization/remove-member",
	"/organization/update-member-role",
]);

const guardRootOrganization = async (ctx: Ctx, context: HookContext) => {
	const session = await getSessionFromCtx(context);
	if (!session) return;
	const body = record<Record<string, unknown>>(context.body);
	const role = body?.role;
	const verdict = await ctx.runQuery(internal.security.rootOrganizationGuard, {
		path: context.path,
		organizationId:
			text(context.body, "organizationId") ??
			session.session.activeOrganizationId ??
			undefined,
		member:
			text(context.body, "memberIdOrEmail") ?? text(context.body, "memberId"),
		role:
			typeof role === "string"
				? [role]
				: Array.isArray(role)
					? role.filter((r): r is string => typeof r === "string")
					: undefined,
		userId: session.user.id,
		sessionId: session.session.id,
	});
	if (!verdict) return;
	if ("stepUp" in verdict) {
		throw new APIError("FORBIDDEN", {
			message: STEP_UP_MESSAGE,
			code: STEP_UP_REQUIRED,
			organizationId: verdict.stepUp,
		});
	}
	throw new APIError("FORBIDDEN", {
		message: verdict.refused,
		code: "ROOT_ORGANIZATION",
	});
};

// Endpoints that check the password of a signed-in session: a stolen
// session guesses no faster here than at /step-up/password.
export const PASSWORD_CHECK_PATHS: ReadonlySet<string> = new Set([
	"/change-password",
	"/two-factor/enable",
	"/two-factor/disable",
	"/two-factor/get-totp-uri",
	"/two-factor/generate-backup-codes",
	"/delete-user",
]);

// Signing out or revoking sign-ins ends the terminals and file browsers
// they opened (live/revoke.ts).
const endInteractive = async (
	ctx: Ctx,
	args: {
		userId: string;
		authSessionId?: string;
		exceptAuthSessionId?: string;
	},
) => {
	if (!isWritable(ctx)) throw new Error("Signing out needs a writable context");
	await ctx.runMutation(internal.live.sessions.endInteractive, args);
};

const endRevokedInteractive = async (ctx: Ctx, context: HookContext) => {
	const session = await getSessionFromCtx(context);
	if (!session) return;
	const userId = session.user.id;
	if (context.path === "/sign-out") {
		await endInteractive(ctx, { userId, authSessionId: session.session.id });
	} else if (context.path === "/revoke-session") {
		const token = text(context.body, "token");
		const target = token
			? await context.context.internalAdapter.findSession(token)
			: null;
		if (target?.session.userId === userId) {
			await endInteractive(ctx, { userId, authSessionId: target.session.id });
		}
	} else if (context.path === "/revoke-sessions") {
		await endInteractive(ctx, { userId });
	} else if (context.path === "/revoke-other-sessions") {
		await endInteractive(ctx, {
			userId,
			exceptAuthSessionId: session.session.id,
		});
	}
};

const SESSION_ENDING_PATHS: ReadonlySet<string> = new Set([
	"/sign-out",
	"/revoke-session",
	"/revoke-sessions",
	"/revoke-other-sessions",
]);

// Runs from the before-hook in auth.ts, for every auth endpoint.
export const securityBefore = async (ctx: Ctx, context: HookContext) => {
	if (PASSWORD_CHECK_PATHS.has(context.path)) {
		const session = await getSessionFromCtx(context);
		if (session) await limitStepUp(ctx, session.user.id);
	}
	if (SESSION_ENDING_PATHS.has(context.path)) {
		await endRevokedInteractive(ctx, context);
	}
	if (FRESH_SESSION_PATHS.has(context.path)) {
		await requireFreshSession(ctx, context);
	}
	const method = STEP_UP_PATHS[context.path];
	if (method && stepUpScope(context.headers)) {
		await beginStepUp(ctx, context, method);
	}
	if (TWO_FACTOR_PATHS.has(context.path)) {
		await beginTwoFactor(ctx, context);
	}
	if (ROOT_ORGANIZATION_PATHS.has(context.path)) {
		await guardRootOrganization(ctx, context);
	}
	if (DANGEROUS_ORGANIZATION_PATHS.has(context.path)) {
		await requireOrganizationStepUp(ctx, context);
	}
	if (context.path === "/reset-password" && isWritable(ctx)) {
		const token =
			text(context.body, "token") ?? text(context.query, "token") ?? "";
		if (
			!(await ctx.runMutation(internal.users.admitPasswordReset, { token }))
		) {
			throw new APIError("BAD_REQUEST", RESET_LINK_WITHDRAWN);
		}
	}
	if (context.path === "/sign-out") {
		const session = await getSessionFromCtx(context);
		if (session) {
			await recordAuthEvent(ctx, context.headers, {
				action: "auth.sign_out",
				userId: session.user.id,
				account: true,
			});
		}
	}
};

const grantStepUp = async (
	ctx: Writable,
	args: {
		sessionId: string;
		userId: string;
		organizationId?: string;
		method: StepUpMethod;
		ip?: string;
		userAgent?: string;
	},
) => {
	try {
		return await ctx.runMutation(internal.stepUp.grant, args);
	} catch (error) {
		if (error instanceof ConvexError && typeof error.data === "string") {
			throw new APIError("FORBIDDEN", {
				message: error.data,
				code: "NOT_A_MEMBER",
			});
		}
		throw error;
	}
};

const stepUpFailed = async (
	ctx: Writable,
	headers: Headers | undefined,
	args: {
		userId: string;
		organizationId?: string;
		method: StepUpMethod;
		reason: string;
	},
) => {
	await ctx.runMutation(internal.stepUp.recordFailure, {
		...args,
		...requestInfo(headers),
	});
};

// A passkey or TOTP check that carried STEP_UP_HEADER: on success the
// session the browser already has is confirmed, and the session the
// passkey sign-in created is deleted before its cookie leaves.
const finishStepUp = async (
	ctx: Ctx,
	context: HookContext,
	scope: { organizationId?: string },
	method: StepUpMethod,
) => {
	if (!isWritable(ctx)) return;
	const session = await getSessionFromCtx(context);
	if (!session) return;
	const returned = afterHook(context).returned;
	const base = {
		userId: session.user.id,
		organizationId: scope.organizationId,
		method,
	};
	if (isAPIError(returned)) {
		await stepUpFailed(ctx, context.headers, {
			...base,
			reason: String(errorCode(returned) ?? "invalid"),
		});
		return;
	}
	if (method === "passkey") {
		const created = context.context.newSession;
		if (created) {
			await context.context.internalAdapter.deleteSession(
				created.session.token,
			);
		}
		context.context.setNewSession(null);
		afterHook(context).responseHeaders?.delete("set-cookie");
		if (created?.user.id !== session.user.id) {
			await stepUpFailed(ctx, context.headers, {
				...base,
				reason: "other_account",
			});
			throw new APIError("UNAUTHORIZED", {
				message: "This passkey belongs to another account",
				code: "PASSKEY_NOT_FOUND",
			});
		}
	}
	const { expiresAt } = await grantStepUp(ctx, {
		...base,
		sessionId: session.session.id,
		...requestInfo(context.headers),
	});
	return context.json({ stepUp: true, expiresAt });
};

const tokenPayload = (token: string | undefined) => {
	try {
		const payload = (token ?? "").split(".")[1] ?? "";
		const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
		return record<{ email?: unknown; updateTo?: unknown }>(
			JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))),
		);
	} catch {
		return undefined;
	}
};

type MemberResult = {
	userId?: string;
	organizationId?: string;
	role?: string;
	user?: { email?: string; name?: string };
};

const memberTarget = async (ctx: Ctx, member: MemberResult | undefined) => {
	if (!member?.userId) return undefined;
	const name =
		member.user?.email ??
		(
			await ctx.runQuery(components.betterAuth.users.accountState, {
				userId: member.userId,
			})
		)?.email;
	return { type: "user", id: member.userId, name };
};

// The sign-in checked a credential just now; see signInProofs.
const provedSignIn = async (
	ctx: Ctx,
	created: { session: { id: string }; user: { id: string } },
	method: string,
) => {
	if (!isWritable(ctx)) return;
	await ctx.runMutation(internal.stepUp.recordSignIn, {
		sessionId: created.session.id,
		userId: created.user.id,
		method,
	});
};

// What the endpoint did, once it is done. Runs as the last after-hook, so
// two-factor has already held back a sign-in that still needs the code.
const auditEndpoint = async (ctx: Ctx, context: HookContext) => {
	const returned = afterHook(context).returned;
	// Redirects (verify-email) are APIErrors too.
	const failed = isAPIError(returned) && returned.statusCode >= 400;
	const reason = failed ? String(errorCode(returned)) : undefined;
	const result = failed ? undefined : record<Record<string, unknown>>(returned);
	const created = context.context.newSession;
	const actor = async () =>
		created?.user.id ??
		context.context.session?.user.id ??
		(await getSessionFromCtx(context).catch(() => null))?.user.id;
	const event = (e: AuthEvent) => recordAuthEvent(ctx, context.headers, e);
	switch (context.path) {
		case "/sign-in/email": {
			const email = text(context.body, "email")?.trim().toLowerCase();
			if (failed) {
				return await event({
					action: "auth.sign_in_failed",
					email,
					account: true,
					outcome: "failed",
					details: { method: "password", reason: reason ?? "" },
				});
			}
			if (created) {
				await provedSignIn(ctx, created, "password");
				return await event({
					action: "auth.sign_in",
					userId: created.user.id,
					account: true,
					details: { method: "password" },
				});
			}
			return;
		}
		case "/passkey/verify-authentication":
			if (failed) {
				return await event({
					action: "auth.sign_in_failed",
					outcome: "failed",
					details: { method: "passkey", reason: reason ?? "" },
				});
			}
			if (created) {
				await provedSignIn(ctx, created, "passkey");
				return await event({
					action: "auth.sign_in",
					userId: created.user.id,
					account: true,
					details: { method: "passkey" },
				});
			}
			return;
		case "/two-factor/verify-totp":
		case "/two-factor/verify-backup-code": {
			const method =
				context.path === "/two-factor/verify-totp" ? "totp" : "backup_code";
			const key = attemptKey(context);
			const attempt = (key && twoFactorAttempts.get(key)) || {};
			if (attempt.pendingUserId && !attempt.sessionUserId) {
				if (failed) {
					// The password was right; the account is the pending sign-in's.
					return await event({
						action: "auth.sign_in_failed",
						userId: attempt.pendingUserId,
						account: true,
						outcome: "failed",
						details: { method, reason: reason ?? "" },
					});
				}
				if (created?.user.id === attempt.pendingUserId) {
					await provedSignIn(ctx, created, method);
					return await event({
						action: "auth.sign_in",
						userId: created.user.id,
						account: true,
						details: { method },
					});
				}
				return;
			}
			if (!attempt.sessionUserId) return;
			if (failed) {
				return await event({
					action: "auth.two_factor_failed",
					userId: attempt.sessionUserId,
					account: true,
					outcome: "failed",
					details: { method, reason: reason ?? "" },
				});
			}
			const enabledNow =
				(created?.user as { twoFactorEnabled?: boolean } | undefined)
					?.twoFactorEnabled === true;
			if (
				context.path === "/two-factor/verify-totp" &&
				attempt.twoFactorEnabledBefore === false &&
				enabledNow
			) {
				return await event({
					action: "auth.two_factor_enable",
					userId: attempt.sessionUserId,
					account: true,
				});
			}
			return;
		}
		case "/change-password": {
			// "Sign out other devices" ends their terminals and file browsers
			// too; the ones this sign-in opened stay.
			const userId = context.context.session?.user.id;
			if (
				!failed &&
				userId &&
				(context.body as { revokeOtherSessions?: unknown } | undefined)
					?.revokeOtherSessions === true
			) {
				await endInteractive(ctx, {
					userId,
					exceptAuthSessionId: context.context.session?.session.id,
				});
			}
			if (!failed && userId && isWritable(ctx)) {
				await ctx.runMutation(internal.users.withdrawPasswordResetLinks, {
					userId,
				});
			}
			return await event({
				action: "auth.password_change",
				userId: await actor(),
				account: true,
				...(failed
					? { outcome: "failed", details: { reason: reason ?? "" } }
					: {}),
			});
		}
		case "/request-password-reset":
			if (failed) return;
			return await event({
				action: "auth.password_reset_request",
				email: text(context.body, "email")?.trim().toLowerCase(),
				account: true,
			});
		case "/change-email":
			return await event({
				action: "auth.email_change_request",
				userId: await actor(),
				account: true,
				...(failed
					? { outcome: "failed", details: { reason: reason ?? "" } }
					: { details: { newEmail: text(context.body, "newEmail") ?? "" } }),
			});
		case "/verify-email": {
			const token = text(context.query, "token");
			if (failed || !token || !isChangeEmailVerification(token)) return;
			const payload = tokenPayload(token);
			const updateTo =
				typeof payload?.updateTo === "string" ? payload.updateTo : undefined;
			return await event({
				action: "auth.email_change",
				userId: await actor(),
				email: updateTo,
				account: true,
				details: {
					from: typeof payload?.email === "string" ? payload.email : "",
					to: updateTo ?? "",
				},
			});
		}
		case "/two-factor/disable":
			return await event({
				action: "auth.two_factor_disable",
				userId: await actor(),
				account: true,
				...(failed
					? { outcome: "failed", details: { reason: reason ?? "" } }
					: {}),
			});
		case "/two-factor/generate-backup-codes":
			if (failed) return;
			return await event({
				action: "auth.backup_codes_regenerate",
				userId: await actor(),
				account: true,
			});
		case "/passkey/verify-registration":
			if (failed) return;
			return await event({
				action: "auth.passkey_add",
				userId: await actor(),
				account: true,
				target: {
					type: "passkey",
					id: typeof result?.id === "string" ? result.id : undefined,
					name: typeof result?.name === "string" ? result.name : undefined,
				},
			});
		case "/passkey/delete-passkey":
			return await event({
				action: "auth.passkey_remove",
				userId: await actor(),
				account: true,
				target: { type: "passkey", id: text(context.body, "id") },
				...(failed
					? { outcome: "failed", details: { reason: reason ?? "" } }
					: {}),
			});
		case "/revoke-session":
		case "/revoke-sessions":
		case "/revoke-other-sessions":
			if (failed) return;
			return await event({
				action: "auth.session_revoke",
				userId: await actor(),
				account: true,
				details: { scope: context.path.slice(1) },
			});
		case "/organization/remove-member": {
			if (failed) return;
			const member = record<MemberResult>(result?.member);
			return await event({
				action: "member.remove",
				userId: await actor(),
				organizationId: member?.organizationId,
				target: await memberTarget(ctx, member),
			});
		}
		case "/organization/update-member-role": {
			if (failed) return;
			const member = record<MemberResult>(result);
			return await event({
				action: "member.role_change",
				userId: await actor(),
				organizationId: member?.organizationId,
				target: await memberTarget(ctx, member),
				details: { role: member?.role ?? text(context.body, "role") ?? "" },
			});
		}
		case "/organization/leave":
			if (failed) return;
			return await event({
				action: "member.leave",
				userId: await actor(),
				organizationId: text(context.body, "organizationId"),
			});
		case "/organization/delete":
		case "/organization/update":
		case "/organization/create": {
			if (failed) return;
			const organization = record<{ id?: unknown; name?: unknown }>(result);
			const id =
				typeof organization?.id === "string" ? organization.id : undefined;
			return await event({
				action:
					context.path === "/organization/delete"
						? "organization.delete"
						: context.path === "/organization/update"
							? "organization.update"
							: "organization.create",
				userId: await actor(),
				organizationId: id,
				target: {
					type: "organization",
					id,
					name:
						typeof organization?.name === "string"
							? organization.name
							: undefined,
				},
			});
		}
		case "/organization/accept-invitation":
		case "/organization/reject-invitation":
		case "/organization/cancel-invitation": {
			if (failed) return;
			const invitation = record<{
				id?: unknown;
				email?: unknown;
				organizationId?: unknown;
			}>(result?.invitation ?? result);
			return await event({
				action:
					context.path === "/organization/accept-invitation"
						? "invitation.accept"
						: context.path === "/organization/reject-invitation"
							? "invitation.decline"
							: "invitation.cancel",
				userId: await actor(),
				organizationId:
					typeof invitation?.organizationId === "string"
						? invitation.organizationId
						: undefined,
				target: {
					type: "invitation",
					id: typeof invitation?.id === "string" ? invitation.id : undefined,
					name:
						typeof invitation?.email === "string"
							? invitation.email
							: undefined,
				},
			});
		}
	}
};

const stepUpWithPassword = (ctx: Ctx) =>
	createAuthEndpoint(
		"/step-up/password",
		{ method: "POST", use: [sensitiveSessionMiddleware] },
		async (context) => {
			if (!isWritable(ctx)) {
				throw new APIError("INTERNAL_SERVER_ERROR", {
					message: "Step-up needs a writable context",
				});
			}
			const { session, user } = context.context.session;
			const password = text(context.body, "password") ?? "";
			const organizationId = text(context.body, "organizationId");
			await limitStepUp(ctx, user.id);
			try {
				await context.context.password.checkPassword(user.id, {
					...context,
					body: { password },
				});
			} catch (error) {
				await stepUpFailed(ctx, context.headers, {
					userId: user.id,
					organizationId,
					method: "password",
					reason: String(errorCode(error) ?? "invalid"),
				});
				throw error;
			}
			const { expiresAt } = await grantStepUp(ctx, {
				sessionId: session.id,
				userId: user.id,
				organizationId,
				method: "password",
				...requestInfo(context.headers),
			});
			return context.json({ stepUp: true, expiresAt });
		},
	);

// Last in the plugin list (auth.ts), so its after-hook sees what the other
// plugins made of the request.
export const securityPlugin = (ctx: Ctx) =>
	({
		id: "panara-cloud-security",
		endpoints: { stepUpWithPassword: stepUpWithPassword(ctx) },
		hooks: {
			after: [
				{
					matcher: () => true,
					handler: createAuthMiddleware(async (context) => {
						const method = STEP_UP_PATHS[context.path];
						const scope = method ? stepUpScope(context.headers) : null;
						if (method && scope) {
							return await finishStepUp(ctx, context, scope, method);
						}
						await auditEndpoint(ctx, context);
					}),
				},
			],
		},
	}) satisfies BetterAuthPlugin;
