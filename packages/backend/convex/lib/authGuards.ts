// How long a credential sign-in counts as recent (FRESH_SESSION_PATHS and
// lib/stepUp.ts). Kept free of imports: the schema reaches this file
// through lib/mounts.
export const FRESH_AGE_SECONDS = 5 * 60;

// Account endpoints that need a credential sign-in from the last 5 minutes
// or a step-up (lib/authSecurity.ts): the account changes that don't ask
// for the password, and every path Better Auth guarded with its own
// freshAge, which is off (authOptions.ts; freshSession.test.ts keeps the
// list complete).
export const FRESH_SESSION_PATHS: ReadonlySet<string> = new Set([
	"/change-email",
	"/passkey/delete-passkey",
	"/passkey/generate-register-options",
	"/passkey/verify-registration",
	"/list-sessions",
	"/unlink-account",
	"/delete-user",
]);

export const isFresh = (createdAt: Date | string | number, now = Date.now()) =>
	now - new Date(createdAt).getTime() < FRESH_AGE_SECONDS * 1000;

export const SESSION_NOT_FRESH = {
	message: "Session is not fresh",
	code: "SESSION_NOT_FRESH",
} as const;

// The answer to a reset link an administrator made and could no longer make
// (users.ts admitPasswordReset).
export const RESET_LINK_WITHDRAWN = {
	message:
		"This reset link no longer works. Ask an administrator for a new one.",
	code: "RESET_LINK_WITHDRAWN",
};
