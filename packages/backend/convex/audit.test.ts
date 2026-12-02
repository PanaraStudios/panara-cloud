import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import { AUDIT_RETENTION_MS } from "./audit";
import {
	addAccount,
	asSession,
	authFetch,
	authSetup,
	enableTotp,
	PASSWORD,
	signIn,
	stepUpWithPassword,
	totpCode,
	viaProxy,
	withCookies,
} from "./authTest.setup";
import { cleanDetails } from "./lib/audit";
import { addMember, asApiKey, asUser, type TestConvex } from "./test.setup";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
});

const rows = (t: TestConvex) =>
	t.run((ctx) => ctx.db.query("auditEvents").collect());

const ofAction = async (t: TestConvex, action: string) =>
	(await rows(t)).filter((row) => row.action === action);

const BROWSER = { "user-agent": "Mozilla/5.0 (Test) Firefox/140.0" };

describe("account events from the sign-in system", () => {
	test("sign-ins, failed sign-ins and sign-outs, with the proxy's client address", async () => {
		const { t, adminId } = await authSetup();
		const failed = await authFetch(t, "/sign-in/email", {
			body: { email: "admin@example.test", password: "a wrong password" },
			headers: { ...viaProxy("198.51.100.7"), ...BROWSER },
		});
		expect(failed.status).toBe(401);
		await authFetch(t, "/sign-in/email", {
			body: { email: "nobody@example.test", password: "whatever password" },
			headers: viaProxy("198.51.100.8"),
		});
		const session = await signIn(t, "admin@example.test", {
			...viaProxy("203.0.113.9"),
			...BROWSER,
		});
		const signOut = await authFetch(t, "/sign-out", {
			body: {},
			cookie: session.cookie,
		});
		expect(signOut.status).toBe(200);
		const failures = await ofAction(t, "auth.sign_in_failed");
		expect(failures).toHaveLength(2);
		expect(failures[0]).toMatchObject({
			actorType: "anonymous",
			actorEmail: "admin@example.test",
			accountUserId: adminId,
			outcome: "failed",
			ip: "198.51.100.7",
			userAgent: BROWSER["user-agent"],
			details: { method: "password" },
		});
		expect(failures[1]).toMatchObject({
			ip: "198.51.100.8",
		});
		// No account has that address: what was typed isn't kept.
		expect(failures[1]?.actorEmail).toBeUndefined();
		expect(failures[1]?.accountUserId).toBeUndefined();
		const [signedIn] = await ofAction(t, "auth.sign_in");
		expect(signedIn).toMatchObject({
			actorType: "user",
			actorUserId: adminId,
			actorEmail: "admin@example.test",
			accountUserId: adminId,
			ip: "203.0.113.9",
			details: { method: "password" },
		});
		expect(await ofAction(t, "auth.sign_out")).toHaveLength(1);
		expect(JSON.stringify(await rows(t))).not.toContain("a wrong password");
	});

	test("a failed sign-in keeps what was typed only when it is an email address", async () => {
		const { t } = await authSetup();
		await authFetch(t, "/sign-in/email", {
			body: { email: "<script>not an address", password: "whatever password" },
		});
		const failures = await ofAction(t, "auth.sign_in_failed");
		expect(failures.length).toBeLessThanOrEqual(1);
		for (const row of failures) expect(row.actorEmail).toBeUndefined();
		expect(JSON.stringify(await rows(t))).not.toContain("<script>");
	});

	test("an address the proxy didn't vouch for is not recorded", async () => {
		const { t } = await authSetup();
		await signIn(t, "admin@example.test", {
			"x-panara-cloud-client-ip": "192.0.2.1",
		});
		const [signedIn] = await ofAction(t, "auth.sign_in");
		expect(signedIn?.ip).toBeUndefined();
	});

	test("password changes, two-factor and a sign-in that needs the code", async () => {
		const { t, adminId } = await authSetup();
		const session = await signIn(t, "admin@example.test");
		const wrong = await authFetch(t, "/change-password", {
			body: {
				currentPassword: "not my password",
				newPassword: "another long password",
			},
			cookie: session.cookie,
		});
		expect(wrong.status).toBe(400);
		const { secret, session: after2fa } = await enableTotp(t, session);
		const changed = await authFetch(t, "/change-password", {
			body: { currentPassword: PASSWORD, newPassword: "another long password" },
			cookie: after2fa.cookie,
		});
		expect(changed.status).toBe(200);
		expect(
			(await ofAction(t, "auth.password_change")).map((row) => row.outcome),
		).toEqual(["failed", "success"]);
		expect(await ofAction(t, "auth.two_factor_enable")).toHaveLength(1);
		const pending = await authFetch(t, "/sign-in/email", {
			body: { email: "admin@example.test", password: "another long password" },
		});
		expect(await pending.json()).toMatchObject({ twoFactorRedirect: true });
		// Held back for the code: not a sign-in yet.
		expect(await ofAction(t, "auth.sign_in")).toHaveLength(1);
		const cookie = withCookies("", pending);
		const bad = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: "000000" },
			cookie,
		});
		expect(bad.status).toBe(401);
		// The code that turned 2FA on was used once already.
		const reused = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret) },
			cookie,
		});
		expect(reused.status).toBe(401);
		const good = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret, Date.now() + 30_000) },
			cookie,
		});
		expect(good.status).toBe(200);
		const signIns = await ofAction(t, "auth.sign_in");
		expect(signIns.at(-1)).toMatchObject({
			accountUserId: adminId,
			details: { method: "totp" },
		});
		const [failedCode] = (await ofAction(t, "auth.sign_in_failed")).filter(
			(row) => row.details?.method === "totp",
		);
		expect(failedCode).toMatchObject({
			accountUserId: adminId,
			outcome: "failed",
		});
		const fresh = withCookies(cookie, good);
		const disable = await authFetch(t, "/two-factor/disable", {
			body: { password: "another long password" },
			cookie: fresh,
		});
		expect(disable.status).toBe(200);
		expect(await ofAction(t, "auth.two_factor_disable")).toHaveLength(1);
	});

	test("sessions signed out from the account page", async () => {
		const { t, adminId } = await authSetup();
		const current = await signIn(t, "admin@example.test");
		const other = await signIn(t, "admin@example.test");
		await asSession(t, current).mutation(api.account.revokeSession, {
			sessionId: other.sessionId,
		});
		await signIn(t, "admin@example.test");
		await asSession(t, current).mutation(api.account.revokeOtherSessions, {});
		expect(
			(await ofAction(t, "auth.session_revoke")).map((row) => ({
				account: row.accountUserId,
				scope: row.details?.scope,
			})),
		).toEqual([
			{ account: adminId, scope: "one" },
			{ account: adminId, scope: "others" },
		]);
	});
});

// An organization created through Better Auth (so its member rows and
// their mirror exist), with a second member. The instance administrator's
// first organization (the root, which can't be deleted) comes before it.
const organizationScenario = async () => {
	const { t, adminId } = await authSetup();
	const session = await signIn(t, "admin@example.test");
	const root = await authFetch(t, "/organization/create", {
		body: { name: "Panel", slug: "panel" },
		cookie: session.cookie,
	});
	expect(root.status).toBe(200);
	const created = await authFetch(t, "/organization/create", {
		body: { name: "Acme", slug: "acme" },
		cookie: session.cookie,
	});
	expect(created.status).toBe(200);
	const { id: organizationId } = (await created.json()) as { id: string };
	const memberId = await addAccount(t, "bob@example.test", "Bob");
	const member = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "member",
			data: {
				organizationId,
				userId: memberId,
				role: "member",
				createdAt: Date.now(),
			},
		},
	} as never)) as { _id: string };
	await addMember(t, organizationId, memberId, "member");
	return { t, adminId, session, organizationId, memberId, member };
};

describe("organization endpoints of the sign-in system", () => {
	test("role changes, removals and deleting the organization ask for a step-up when the setting is on, and are audited", async () => {
		const s = await organizationScenario();
		const { t, session, organizationId } = s;
		expect((await stepUpWithPassword(t, session, organizationId)).status).toBe(
			200,
		);
		await asSession(t, session).mutation(api.security.setRequireStepUp, {
			organizationId,
			enabled: true,
		});
		vi.setSystemTime(Date.now() + 6 * 60 * 1000);
		const roleChange = () =>
			authFetch(t, "/organization/update-member-role", {
				body: { memberId: s.member._id, role: "admin", organizationId },
				cookie: session.cookie,
			});
		const refused = await roleChange();
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ code: "STEP_UP_REQUIRED" });
		expect((await stepUpWithPassword(t, session, organizationId)).status).toBe(
			200,
		);
		expect((await roleChange()).status).toBe(200);
		const [changed] = await ofAction(t, "member.role_change");
		expect(changed).toMatchObject({
			organizationId,
			actorUserId: s.adminId,
			targetId: s.memberId,
			targetName: "bob@example.test",
			details: { role: "admin" },
		});
		const removed = await authFetch(t, "/organization/remove-member", {
			body: { memberIdOrEmail: "bob@example.test", organizationId },
			cookie: session.cookie,
		});
		expect(removed.status).toBe(200);
		expect(await ofAction(t, "member.remove")).toMatchObject([
			{ organizationId, targetName: "bob@example.test" },
		]);
		vi.setSystemTime(Date.now() + 6 * 60 * 1000);
		const deleteOrganization = () =>
			authFetch(t, "/organization/delete", {
				body: { organizationId },
				cookie: session.cookie,
			});
		expect((await deleteOrganization()).status).toBe(403);
		expect((await stepUpWithPassword(t, session, organizationId)).status).toBe(
			200,
		);
		expect((await deleteOrganization()).status).toBe(200);
		expect(await ofAction(t, "organization.delete")).toMatchObject([
			{ organizationId, targetName: "Acme", actorUserId: s.adminId },
		]);
	});

	test("with the setting off they go ahead without a step-up", async () => {
		const s = await organizationScenario();
		const response = await authFetch(s.t, "/organization/update-member-role", {
			body: {
				memberId: s.member._id,
				role: "admin",
				organizationId: s.organizationId,
			},
			cookie: s.session.cookie,
		});
		expect(response.status).toBe(200);
	});
});

describe("reading the audit log", () => {
	const seed = async () => {
		const { t, adminId } = await authSetup();
		const bobId = await addAccount(t, "bob@example.test", "Bob");
		await addMember(t, "org1", adminId, "owner");
		await addMember(t, "org1", bobId, "admin");
		await addMember(t, "org1", "carol", "member");
		await addMember(t, "org2", "mallory", "owner");
		const admin = await signIn(t, "admin@example.test");
		const bob = await signIn(t, "bob@example.test");
		return { t, adminId, bobId, admin, bob };
	};

	test("owners and admins read their organization's log, newest first, with filters", async () => {
		const { t, adminId, bobId, admin, bob } = await seed();
		const start = Date.now();
		for (const name of ["one", "two", "three"]) {
			vi.setSystemTime(Date.now() + 1000);
			await asSession(t, admin).mutation(api.projects.create, {
				organizationId: "org1",
				name,
			});
		}
		vi.setSystemTime(Date.now() + 1000);
		const { projectId } = await asSession(t, bob).mutation(
			api.projects.create,
			{ organizationId: "org1", name: "bobs" },
		);
		vi.setSystemTime(Date.now() + 1000);
		await asSession(t, bob).mutation(api.projects.remove, { projectId });
		await asSession(t, admin)
			.mutation(api.projects.create, {
				organizationId: "org2",
				name: "elsewhere",
			})
			.catch(() => null);
		const list = (filters: Record<string, unknown> = {}, numItems = 10) =>
			asSession(t, bob).query(api.audit.list, {
				organizationId: "org1",
				paginationOpts: { numItems, cursor: null },
				...filters,
			});
		const all = await list();
		expect(all.page.map((row) => `${row.action}:${row.targetName}`)).toEqual([
			"project.delete:bobs",
			"project.create:bobs",
			"project.create:three",
			"project.create:two",
			"project.create:one",
		]);
		expect(
			(await list({ actorUserId: adminId })).page.map((row) => row.targetName),
		).toEqual(["three", "two", "one"]);
		expect(
			(await list({ action: "project.delete" })).page.map(
				(row) => row.actorUserId,
			),
		).toEqual([bobId]);
		expect(
			(await list({ actorUserId: bobId, action: "project.create" })).page,
		).toHaveLength(1);
		expect(
			(await list({ from: start + 1500, to: start + 3500 })).page.map(
				(row) => row.targetName,
			),
		).toEqual(["three", "two"]);
		const first = await list({}, 2);
		expect(first.isDone).toBe(false);
		const second = await asSession(t, bob).query(api.audit.list, {
			organizationId: "org1",
			paginationOpts: { numItems: 2, cursor: first.continueCursor },
		});
		expect(second.page.map((row) => row.targetName)).toEqual(["three", "two"]);
	});

	test("members, outsiders and API keys don't read it", async () => {
		const { t, adminId } = await seed();
		const args = {
			organizationId: "org1",
			paginationOpts: { numItems: 10, cursor: null },
		};
		await expect(
			asUser(t, "carol").query(api.audit.list, args),
		).rejects.toThrow(/admin role/);
		await expect(
			asUser(t, "mallory").query(api.audit.list, args),
		).rejects.toThrow(/Not a member/);
		await expect(
			asApiKey(t, adminId, "org1").query(api.audit.list, args),
		).rejects.toThrow(/API key/);
		await expect(
			asUser(t, adminId).query(api.audit.list, {
				...args,
				paginationOpts: { numItems: 1000, cursor: null },
			}),
		).rejects.toThrow(/At most 500/);
	});

	test("each user reads their own account events", async () => {
		const { t, adminId, admin, bobId } = await seed();
		const mine = await asSession(t, admin).query(api.audit.mine, {
			paginationOpts: { numItems: 20, cursor: null },
		});
		expect(mine.page.length).toBeGreaterThan(0);
		expect(mine.page.every((row) => row.accountUserId === adminId)).toBe(true);
		const bobs = await asUser(t, bobId).query(api.audit.mine, {
			paginationOpts: { numItems: 20, cursor: null },
		});
		expect(bobs.page.every((row) => row.accountUserId === bobId)).toBe(true);
		await expect(
			asApiKey(t, adminId, "org1").query(api.audit.mine, {
				paginationOpts: { numItems: 20, cursor: null },
			}),
		).rejects.toThrow(/API key/);
	});
});

describe("retention and hygiene", () => {
	test("events older than 90 days are pruned in batches", async () => {
		const { t } = await authSetup();
		const now = Date.now();
		await t.run(async (ctx) => {
			for (let i = 0; i < 450; i++) {
				await ctx.db.insert("auditEvents", {
					at: now - AUDIT_RETENTION_MS - 1000 - i,
					actorType: "system",
					action: "project.create",
					outcome: "success",
				});
			}
			await ctx.db.insert("auditEvents", {
				at: now - AUDIT_RETENTION_MS + 60_000,
				actorType: "system",
				action: "project.delete",
				outcome: "success",
			});
		});
		vi.useFakeTimers();
		vi.setSystemTime(now);
		await t.mutation(internal.audit.prune, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await rows(t)).map((row) => row.action)).toEqual(
			expect.arrayContaining(["project.delete"]),
		);
		expect(
			(await rows(t)).filter((row) => row.action === "project.create"),
		).toEqual([]);
	});

	test("a flood of failed sign-ins from one address writes a bounded number of rows", async () => {
		const { t } = await authSetup();
		for (let i = 0; i < 25; i++) {
			await authFetch(t, "/sign-in/email", {
				body: {
					email: `guess-${i}@example.test`,
					password: "guessing password",
				},
				headers: viaProxy("198.51.100.66"),
			});
		}
		const failures = await ofAction(t, "auth.sign_in_failed");
		const summaries = failures.filter((row) => row.details?.summary);
		expect(failures.length - summaries.length).toBe(20);
		expect(summaries).toHaveLength(1);
		expect(summaries[0]).toMatchObject({
			ip: "198.51.100.66",
			outcome: "failed",
		});
		// Another address is still recorded.
		await authFetch(t, "/sign-in/email", {
			body: { email: "someone@example.test", password: "guessing password" },
			headers: viaProxy("203.0.113.70"),
		});
		expect(await ofAction(t, "auth.sign_in_failed")).toHaveLength(22);
	});

	test("details never keep credential-like keys", () => {
		expect(
			cleanDetails({
				password: "x",
				newPassword: "x",
				token: "x",
				apiKey: "x",
				secretAccessKey: "x",
				privateKey: "x",
				name: "kept",
				count: 3,
			}),
		).toEqual({ name: "kept", count: 3 });
	});
});
