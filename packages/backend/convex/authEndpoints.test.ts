import { freshSessionMiddleware } from "better-auth/api";
import { describe, expect, test } from "vitest";
import { createAuth } from "./auth";
import { LIMITED_PATHS } from "./authLimits";
import { authEnv, authFetch, authSetup, signIn } from "./authTest.setup";
import { FRESH_SESSION_PATHS } from "./lib/authGuards";
import { PASSWORD_CHECK_PATHS } from "./lib/authSecurity";
import { setup } from "./test.setup";

// Walks every endpoint of the configured Better Auth, so one a plugin or an
// upgrade adds can't slip past the password limit or the fresh-session
// check.

type Endpoint = {
	path?: string;
	options?: { body?: unknown; use?: unknown[] };
};

// The keys of an endpoint's body schema (zod), through optional/default.
const bodyKeys = (schema: unknown): string[] => {
	let current = schema as
		| {
				shape?: Record<string, unknown>;
				_zod?: { def?: { innerType?: unknown } };
		  }
		| undefined;
	for (let i = 0; i < 4 && current; i++) {
		if (current.shape) return Object.keys(current.shape);
		current = current._zod?.def?.innerType as typeof current;
	}
	return [];
};

const endpoints = async () => {
	authEnv();
	const t = setup();
	return await t.run(async (ctx) => {
		const auth = createAuth(ctx);
		return {
			disabled: [...(auth.options.disabledPaths ?? [])],
			freshAge: auth.options.session?.freshAge,
			list: Object.values(auth.api as Record<string, Endpoint>)
				.filter((endpoint) => typeof endpoint.path === "string")
				.map((endpoint) => ({
					path: endpoint.path as string,
					body: bodyKeys(endpoint.options?.body),
					fresh: (endpoint.options?.use ?? []).includes(freshSessionMiddleware),
				})),
		};
	});
};

describe("auth endpoints", () => {
	test("every endpoint that checks a password is limited or off", async () => {
		const { list, disabled } = await endpoints();
		const checked = list.filter(({ body }) =>
			body.some((key) => key === "password" || key === "currentPassword"),
		);
		expect(checked.map(({ path }) => path)).toContain("/change-password");
		const unlimited = checked
			.map(({ path }) => path)
			.filter(
				(path) =>
					!disabled.includes(path) &&
					!PASSWORD_CHECK_PATHS.has(path) &&
					!(path in LIMITED_PATHS),
			);
		expect(
			unlimited,
			"Add these to PASSWORD_CHECK_PATHS (lib/authSecurity.ts) or disabledPaths (authOptions.ts)",
		).toEqual([]);
		expect(disabled).toContain("/verify-password");
	});

	test("Better Auth's own freshness check is off and every path it guarded is ours", async () => {
		const { list, freshAge } = await endpoints();
		expect(freshAge).toBe(0);
		const guarded = [
			...list.filter(({ fresh }) => fresh).map(({ path }) => path),
			// update-user.mjs checks freshAge inline when no password is given.
			"/delete-user",
		];
		expect(guarded).toEqual(
			expect.arrayContaining([
				"/list-sessions",
				"/unlink-account",
				"/passkey/generate-register-options",
				"/passkey/verify-registration",
			]),
		);
		expect(
			guarded.filter((path) => !FRESH_SESSION_PATHS.has(path)),
			"Add these to FRESH_SESSION_PATHS (lib/authGuards.ts)",
		).toEqual([]);
	});

	test("no answer may be kept by a cache: session, token, lists or refusals", async () => {
		const { t } = await authSetup();
		const { cookie } = await signIn(t, "admin@example.test");
		for (const path of [
			"/get-session",
			"/convex/token",
			"/list-sessions",
			"/organization/list",
		]) {
			const answer = await authFetch(t, path, { cookie });
			expect(answer.headers.get("cache-control"), path).toBe("no-store");
		}
		const anonymous = await authFetch(t, "/convex/token");
		expect(anonymous.status).toBe(401);
		expect(anonymous.headers.get("cache-control")).toBe("no-store");
		const refused = await authFetch(t, "/sign-in/email", {
			body: { email: "admin@example.test", password: "not the password" },
		});
		expect(refused.status).toBe(401);
		expect(refused.headers.get("cache-control")).toBe("no-store");
	});
});
