import rateLimiter from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { components, internal } from "./_generated/api";
import { setup, type TestConvex } from "./test.setup";

const SITE = "http://localhost:3000";
const PASSWORD = "correct horse battery";

const post = (t: TestConvex, path: string, body: object, cookie = "") =>
	t.fetch(`/api/auth${path}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: SITE,
			...(cookie ? { Cookie: cookie } : {}),
		},
		body: JSON.stringify(body),
	});

const cookieOf = (response: Response) =>
	(response.headers.getSetCookie?.() ?? [])
		.map((c) => c.split(";")[0])
		.join("; ");

const signUpAdmin = async (t: TestConvex, email: string) => {
	const { url } = await t.action(internal.install.setupLink, {});
	const response = await post(t, "/sign-up/email", {
		name: "Admin",
		email,
		password: PASSWORD,
		setupToken: new URL(url).searchParams.get("setup"),
	});
	expect(response.status).toBe(200);
};

const signIn = async (t: TestConvex, email: string) => {
	const response = await post(t, "/sign-in/email", {
		email,
		password: PASSWORD,
	});
	expect(response.status).toBe(200);
	return cookieOf(response);
};

const userId = async (t: TestConvex, email: string) => {
	const user = (await t.run((ctx) =>
		ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: "user",
			where: [{ field: "email", value: email }],
		}),
	)) as { _id: string };
	return user._id;
};

const addPasskey = (t: TestConvex, owner: string, credentialID: string) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "passkey",
			data: {
				userId: owner,
				publicKey: "pk",
				credentialID,
				counter: 0,
				deviceType: "singleDevice",
				backedUp: false,
			},
		} as never,
	}) as Promise<{ _id: string }>;

const SIX_MINUTES = 6 * 60 * 1000;

beforeEach(() => {
	process.env.SITE_URL = SITE;
	process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-123";
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	delete process.env.LOG_AUTH_LINKS;
	vi.useRealTimers();
});

const withAdmin = async () => {
	const t = setup();
	rateLimiter.register(t);
	await signUpAdmin(t, "admin@example.test");
	// Set only now: on an instance without email the first account is
	// verified at sign-up. Change-email then has somewhere to send links.
	process.env.LOG_AUTH_LINKS = "true";
	return t;
};

describe("account changes that don't ask for the password need a recent sign-in", () => {
	test("changing the email address", async () => {
		const t = await withAdmin();
		const cookie = await signIn(t, "admin@example.test");
		const fresh = await post(
			t,
			"/change-email",
			{ newEmail: "new@example.test" },
			cookie,
		);
		expect(fresh.status).toBe(200);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const stale = await post(
			t,
			"/change-email",
			{ newEmail: "other@example.test" },
			cookie,
		);
		expect(stale.status).toBe(403);
		expect(await stale.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });
		const again = await signIn(t, "admin@example.test");
		expect(
			(
				await post(
					t,
					"/change-email",
					{ newEmail: "other@example.test" },
					again,
				)
			).status,
		).toBe(200);
	});

	test("removing a passkey", async () => {
		const t = await withAdmin();
		const owner = await userId(t, "admin@example.test");
		const cookie = await signIn(t, "admin@example.test");
		const first = await addPasskey(t, owner, "cred-1");
		const second = await addPasskey(t, owner, "cred-2");
		expect(
			(await post(t, "/passkey/delete-passkey", { id: first._id }, cookie))
				.status,
		).toBe(200);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const stale = await post(
			t,
			"/passkey/delete-passkey",
			{ id: second._id },
			cookie,
		);
		expect(stale.status).toBe(403);
		expect(await stale.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });
		const remaining = (await t.run((ctx) =>
			ctx.runQuery(components.betterAuth.adapter.findMany, {
				model: "passkey",
				where: [{ field: "userId", value: owner }],
				paginationOpts: { numItems: 10, cursor: null },
			}),
		)) as { page: { _id: string }[] };
		expect(remaining.page.map((p) => p._id)).toEqual([second._id]);
	});

	test("confirming the password stands in for a fresh sign-in, for this session only", async () => {
		const t = await withAdmin();
		const cookie = await signIn(t, "admin@example.test");
		const other = await signIn(t, "admin@example.test");
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const stepUp = await post(
			t,
			"/step-up/password",
			{ password: PASSWORD },
			cookie,
		);
		expect(stepUp.status).toBe(200);
		expect(
			(await post(t, "/change-email", { newEmail: "x@example.test" }, cookie))
				.status,
		).toBe(200);
		expect(
			(await post(t, "/change-email", { newEmail: "y@example.test" }, other))
				.status,
		).toBe(403);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		expect(
			(await post(t, "/change-email", { newEmail: "z@example.test" }, cookie))
				.status,
		).toBe(403);
	});

	test("without a session the endpoints still refuse", async () => {
		const t = await withAdmin();
		expect(
			(await post(t, "/change-email", { newEmail: "x@example.test" })).status,
		).toBe(401);
		expect(
			(await post(t, "/passkey/delete-passkey", { id: "nope" })).status,
		).toBe(401);
	});
});
