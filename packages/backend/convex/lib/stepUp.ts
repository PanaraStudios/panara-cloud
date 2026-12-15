import { ConvexError } from "convex/values";
import { components } from "../_generated/api";
import type { QueryCtx } from "../_generated/server";
import { type Caller, requireCaller } from "./access";
import { isFresh } from "./authGuards";

export const STEP_UP_WINDOW_MS = 5 * 60 * 1000;
export const STEP_UP_REQUIRED = "STEP_UP_REQUIRED";
// The scope of a step-up made for an account change rather than in an
// organization (see the web app's lib/auth/step-up.ts).
export const ACCOUNT_STEP_UP = "account";
export const STEP_UP_MESSAGE =
	"Confirm it's you to continue. This organization asks for your password, a passkey or an authenticator code before dangerous actions.";

// What a refused call throws; the web app opens the step-up dialog on it
// and retries the call.
export type StepUpRequired = {
	code: typeof STEP_UP_REQUIRED;
	organizationId: string;
	message: string;
};

export const stepUpRequiredError = (
	organizationId: string,
	message = STEP_UP_MESSAGE,
) =>
	new ConvexError<StepUpRequired>({
		code: STEP_UP_REQUIRED,
		organizationId,
		message,
	});

export const stepUpEnabled = async (
	ctx: Pick<QueryCtx, "db">,
	organizationId: string,
): Promise<boolean> => {
	const settings = await ctx.db
		.query("organizationSecurity")
		.withIndex("by_organizationId", (q) =>
			q.eq("organizationId", organizationId),
		)
		.first();
	return settings?.requireStepUp === true;
};

export const findGrant = (
	ctx: Pick<QueryCtx, "db">,
	sessionId: string,
	organizationId: string | undefined,
) =>
	ctx.db
		.query("stepUpGrants")
		.withIndex("by_sessionId_and_organizationId", (q) =>
			q.eq("sessionId", sessionId).eq("organizationId", organizationId),
		)
		.order("desc")
		.first();

export const hasRecentStepUp = async (
	ctx: Pick<QueryCtx, "db">,
	caller: Pick<Caller, "userId" | "sessionId">,
	organizationId: string,
	now = Date.now(),
): Promise<boolean> => {
	if (!caller.sessionId) return false;
	const grant = await findGrant(ctx, caller.sessionId, organizationId);
	return (
		grant !== null && grant.userId === caller.userId && grant.expiresAt > now
	);
};

// A credential sign-in from the last 5 minutes proved the identity already.
// Only sessions the sign-in endpoints recorded count (signInProofs), never
// the session's own age: Better Auth also makes sessions without a
// credential check.
export const signedInRecently = async (
	ctx: Pick<QueryCtx, "db">,
	caller: Pick<Caller, "userId" | "sessionId">,
	now = Date.now(),
): Promise<boolean> => {
	if (!caller.sessionId) return false;
	const sessionId = caller.sessionId;
	const proofs = await ctx.db
		.query("signInProofs")
		.withIndex("by_sessionId", (q) => q.eq("sessionId", sessionId))
		.take(5);
	return proofs.some(
		(proof) => proof.userId === caller.userId && isFresh(proof.provedAt, now),
	);
};

// Dangerous actions in an organization that turned the setting on need this
// browser session to have confirmed its identity in this organization within
// STEP_UP_WINDOW_MS, or to have signed in that recently. Call it after the
// permission check, so a caller who may not act at all isn't asked to
// confirm first. API keys have no session to confirm and pass; creating or
// revoking one needs a step-up. `always` asks even while the setting is off
// (changing the setting itself).
export const requireRecentStepUp = async (
	ctx: QueryCtx,
	organizationId: string,
	options: { always?: boolean } = {},
): Promise<void> => {
	if (!options.always && !(await stepUpEnabled(ctx, organizationId))) return;
	const caller = await requireCaller(ctx);
	if (caller.apiKey) return;
	if (
		(await sessionStillActive(ctx, caller)) &&
		((await hasRecentStepUp(ctx, caller, organizationId)) ||
			(await signedInRecently(ctx, caller)))
	) {
		return;
	}
	throw stepUpRequiredError(organizationId);
};

// A grant or proof dies with its session: a signed-out session's Convex
// token stays valid until it expires, but confirms nothing.
const sessionStillActive = async (
	ctx: QueryCtx,
	caller: Pick<Caller, "userId" | "sessionId">,
): Promise<boolean> =>
	caller.sessionId !== null &&
	(await ctx.runQuery(components.betterAuth.account.sessionActive, {
		sessionId: caller.sessionId,
		userId: caller.userId,
	}));

// Account changes accept a step-up of the session in any organization, or
// one made from the account page, in place of a fresh sign-in.
export const hasAccountStepUp = async (
	ctx: Pick<QueryCtx, "db">,
	sessionId: string,
	userId: string,
	now = Date.now(),
): Promise<boolean> => {
	const grants = await ctx.db
		.query("stepUpGrants")
		.withIndex("by_sessionId_and_organizationId", (q) =>
			q.eq("sessionId", sessionId),
		)
		.take(50);
	return grants.some(
		(grant) => grant.userId === userId && grant.expiresAt > now,
	);
};

// Account-wide actions (deleting an account): a credential sign-in from the
// last 5 minutes or a step-up of this session, whatever the organizations
// ask for. Refused with ACCOUNT_STEP_UP, which the web app answers.
export const requireAccountConfirmation = async (
	ctx: QueryCtx,
	message?: string,
): Promise<void> => {
	const caller = await requireCaller(ctx);
	if (
		caller.sessionId &&
		(await sessionStillActive(ctx, caller)) &&
		((await signedInRecently(ctx, caller)) ||
			(await hasAccountStepUp(ctx, caller.sessionId, caller.userId)))
	) {
		return;
	}
	throw stepUpRequiredError(ACCOUNT_STEP_UP, message);
};
