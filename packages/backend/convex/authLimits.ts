import type { GenericCtx } from "@convex-dev/better-auth";
import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { APIError } from "better-auth/api";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";

// Better Auth's own limiter keys on the client IP, which the web app's proxy
// hides. Sign-in is limited per account and client IP, so a stranger can't
// lock an account out, with a looser per-account ceiling against
// distributed guessing; 2FA per pending sign-in; the rest per account.
export const authRateLimiter = new RateLimiter(components.rateLimiter, {
	signIn: { kind: "fixed window", rate: 10, period: 15 * MINUTE },
	signInAccount: { kind: "fixed window", rate: 100, period: HOUR },
	signUp: { kind: "fixed window", rate: 5, period: HOUR },
	accountEmail: { kind: "fixed window", rate: 5, period: HOUR },
	twoFactor: { kind: "fixed window", rate: 10, period: 15 * MINUTE },
	stepUp: { kind: "fixed window", rate: 10, period: 15 * MINUTE },
	passkeySignIn: { kind: "fixed window", rate: 30, period: 15 * MINUTE },
	// Failed sign-ins written to the audit log: per proven client address
	// and in all, then one row a minute saying the rest were not recorded.
	failedSignInAudit: { kind: "fixed window", rate: 20, period: MINUTE },
	failedSignInAuditAll: { kind: "fixed window", rate: 200, period: MINUTE },
	failedSignInAuditSummary: { kind: "fixed window", rate: 1, period: MINUTE },
});

type LimitName =
	| "signIn"
	| "signInAccount"
	| "signUp"
	| "accountEmail"
	| "stepUp"
	| "passkeySignIn";

// Set only by the web app's /api/auth proxy (apps/web/app/api/auth), which
// proves itself with PANARA_CLOUD_PROXY_SECRET: Convex's HTTP endpoint is
// reachable directly, so an unproven client IP header means nothing.
export const CLIENT_IP_HEADER = "x-panara-cloud-client-ip";
export const PROXY_SECRET_HEADER = "x-panara-cloud-proxy-secret";

const sameString = (a: string, b: string) => {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
};

export const trustedClientIp = (headers: Headers | undefined) => {
	const secret = process.env.PANARA_CLOUD_PROXY_SECRET;
	const proof = headers?.get(PROXY_SECRET_HEADER);
	if (!secret || !proof || !sameString(proof, secret)) return null;
	const ip = headers?.get(CLIENT_IP_HEADER)?.trim();
	return ip && ip.length <= 64 ? ip : null;
};

export const LIMITED_PATHS: Record<string, LimitName> = {
	"/sign-in/email": "signIn",
	"/sign-up/email": "signUp",
	"/request-password-reset": "accountEmail",
	"/send-verification-email": "accountEmail",
	"/passkey/verify-authentication": "passkeySignIn",
};

const emailOf = (body: unknown) =>
	body &&
	typeof body === "object" &&
	"email" in body &&
	typeof body.email === "string"
		? body.email.trim().toLowerCase()
		: null;

const limitKeys = async (
	name: LimitName,
	body: unknown,
	headers: Headers | undefined,
): Promise<[LimitName, string][]> => {
	const ip = trustedClientIp(headers) ?? "unknown";
	if (name === "passkeySignIn") return [["passkeySignIn", `ip:${ip}`]];
	const email = emailOf(body);
	if (!email) return [];
	if (name === "signIn") {
		return [
			["signIn", `email:${email}:ip:${ip}`],
			["signInAccount", `email:${email}`],
		];
	}
	return [[name, `email:${email}`]];
};

const tooManyAttempts = (retryAfter: number) => {
	const minutes = Math.max(1, Math.ceil(retryAfter / MINUTE));
	return new APIError("TOO_MANY_REQUESTS", {
		message: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
	});
};

// Second-factor codes (lib/authSecurity.ts decides the key from what it
// verified: the signed pending sign-in, else the client address).
export const limitTwoFactor = async (
	ctx: GenericCtx<DataModel>,
	key: string,
) => {
	if (!("runMutation" in ctx))
		throw new Error("Limits need a writable context");
	const { ok, retryAfter } = await authRateLimiter.limit(ctx, "twoFactor", {
		key,
	});
	if (!ok) throw tooManyAttempts(retryAfter);
};

// Confirming the identity of a signed-in session (lib/authSecurity.ts),
// per account: a stolen session can't guess the password or a code.
export const limitStepUp = async (
	ctx: GenericCtx<DataModel>,
	userId: string,
) => {
	if (!("runMutation" in ctx))
		throw new Error("Limits need a writable context");
	const { ok, retryAfter } = await authRateLimiter.limit(ctx, "stepUp", {
		key: `user:${userId}`,
	});
	if (!ok) throw tooManyAttempts(retryAfter);
};

// Whether a failed sign-in is written to the audit log in full, as the one
// row saying further ones were dropped, or not at all, so a flood of
// guesses can't grow the log without bound.
export const failedSignInAudit = async (
	ctx: GenericCtx<DataModel>,
	headers: Headers | undefined,
): Promise<"record" | "summarize" | "skip"> => {
	if (!("runMutation" in ctx)) return "skip";
	const ip = trustedClientIp(headers);
	const perClient = ip
		? (await authRateLimiter.limit(ctx, "failedSignInAudit", { key: ip })).ok
		: true;
	const overall = (
		await authRateLimiter.limit(ctx, "failedSignInAuditAll", { key: "all" })
	).ok;
	if (perClient && overall) return "record";
	const { ok } = await authRateLimiter.limit(ctx, "failedSignInAuditSummary", {
		key: "all",
	});
	return ok ? "summarize" : "skip";
};

// Runs before every auth endpoint; throws 429 once an account's budget for
// the endpoint is spent.
export const enforceAuthRateLimit = async (
	ctx: GenericCtx<DataModel>,
	path: string,
	body: unknown,
	headers: Headers | undefined,
) => {
	const name = LIMITED_PATHS[path];
	if (!name || !("runMutation" in ctx)) return;
	for (const [limit, key] of await limitKeys(name, body, headers)) {
		const { ok, retryAfter } = await authRateLimiter.limit(ctx, limit, {
			key,
		});
		if (!ok) throw tooManyAttempts(retryAfter);
	}
};
