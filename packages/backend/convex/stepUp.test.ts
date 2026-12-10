import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
	AUTH_SITE,
	addAccount,
	asSession,
	authFetch,
	authSetup,
	createPasskey,
	enableTotp,
	PASSWORD,
	type Session,
	signIn,
	stepUpWithPassword,
	totpCode,
	usePasskey,
	viaProxy,
	withCookies,
} from "./authTest.setup";
import { STEP_UP_REQUIRED } from "./lib/stepUp";
import { addMember, addServer, asApiKey, type TestConvex } from "./test.setup";

const SIX_MINUTES = 6 * 60 * 1000;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
});

const stepUpRefusal = expect.objectContaining({
	data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
});

const auditRows = (t: TestConvex) =>
	t.run((ctx) => ctx.db.query("auditEvents").collect());

const grants = (t: TestConvex) =>
	t.run((ctx) => ctx.db.query("stepUpGrants").collect());

// The administrator owns org1 and org2; org1 asks for a step-up.
const scenario = async () => {
	const { t, adminId } = await authSetup();
	await addMember(t, "org1", adminId, "owner");
	await addMember(t, "org2", adminId, "owner");
	const session = await signIn(t, "admin@example.test");
	// Past the 5 minutes in which a fresh sign-in counts as a step-up.
	vi.setSystemTime(Date.now() + SIX_MINUTES);
	await t.run((ctx) =>
		ctx.db.insert("organizationSecurity", {
			organizationId: "org1",
			requireStepUp: true,
		}),
	);
	const project = (organizationId: string) =>
		asSession(t, session).mutation(api.projects.create, {
			organizationId,
			name: "Shop",
		});
	return { t, adminId, session, project };
};

// A six-digit code that isn't valid in any accepted step around now.
const wrongCode = async (secret: string, start: number) => {
	const valid = new Set([
		await totpCode(secret, Date.now() - 30_000),
		await totpCode(secret, Date.now()),
		await totpCode(secret, Date.now() + 30_000),
	]);
	let n = start;
	while (valid.has(String(n).padStart(6, "0"))) n++;
	return String(n).padStart(6, "0");
};

const createUser = async (t: TestConvex, email: string, verified: boolean) => {
	const { _id } = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "user",
			data: {
				name: email.split("@")[0],
				email,
				emailVerified: verified,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
		},
	} as never)) as { _id: string };
	return _id;
};

const removeProject = (
	t: TestConvex,
	session: Session,
	projectId: Id<"projects">,
) => asSession(t, session).mutation(api.projects.remove, { projectId });

describe("confirming identity before dangerous actions", () => {
	test("a dangerous action is refused until the session confirms with its password, and allowed for 5 minutes", async () => {
		const { t, session, project } = await scenario();
		const first = await project("org1");
		const second = await project("org1");
		await expect(removeProject(t, session, first.projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		const wrong = await stepUpWithPassword(
			t,
			session,
			"org1",
			"not the password!",
			viaProxy("203.0.113.7"),
		);
		expect(wrong.status).toBe(400);
		expect(await grants(t)).toEqual([]);
		const ok = await stepUpWithPassword(
			t,
			session,
			"org1",
			undefined,
			viaProxy("203.0.113.7"),
		);
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ stepUp: true });
		await removeProject(t, session, first.projectId);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		await expect(removeProject(t, session, second.projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		const steps = (await auditRows(t)).filter(
			(row) => row.action === "auth.step_up",
		);
		expect(
			steps.map((row) => ({
				outcome: row.outcome,
				method: row.details?.method,
				organizationId: row.organizationId,
				ip: row.ip,
			})),
		).toEqual([
			{
				outcome: "failed",
				method: "password",
				organizationId: "org1",
				ip: "203.0.113.7",
			},
			{
				outcome: "success",
				method: "password",
				organizationId: "org1",
				ip: "203.0.113.7",
			},
		]);
		expect(JSON.stringify(await auditRows(t))).not.toContain(
			"not the password!",
		);
		const deleted = (await auditRows(t)).find(
			(row) => row.action === "project.delete",
		);
		expect(deleted).toMatchObject({
			organizationId: "org1",
			actorType: "user",
			actorEmail: "admin@example.test",
			targetType: "project",
			targetName: "Shop",
			outcome: "success",
		});
	});

	test("a step-up in one organization doesn't count in another", async () => {
		const { t, session, project } = await scenario();
		await t.run((ctx) =>
			ctx.db.insert("organizationSecurity", {
				organizationId: "org2",
				requireStepUp: true,
			}),
		);
		const inOrg2 = await project("org2");
		expect((await stepUpWithPassword(t, session, "org1")).status).toBe(200);
		await expect(removeProject(t, session, inOrg2.projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		expect((await stepUpWithPassword(t, session, "org2")).status).toBe(200);
		await removeProject(t, session, inOrg2.projectId);
	});

	test("a step-up belongs to its session: another sign-in of the same user must confirm again", async () => {
		const { t, session, project } = await scenario();
		const { projectId } = await project("org1");
		const other = await signIn(t, "admin@example.test");
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		expect((await stepUpWithPassword(t, session, "org1")).status).toBe(200);
		await expect(removeProject(t, other, projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		// A grant names its user too: another owner presenting the confirmed
		// session's id gets nothing.
		const otherId = await addAccount(t, "other@example.test", "Other");
		await addMember(t, "org1", otherId, "owner");
		await expect(
			removeProject(t, { ...session, userId: otherId }, projectId),
		).rejects.toThrow(stepUpRefusal);
		await removeProject(t, session, projectId);
	});

	test("a sign-in from the last 5 minutes counts as a step-up, in every organization of the user", async () => {
		const { t, project } = await scenario();
		await t.run((ctx) =>
			ctx.db.insert("organizationSecurity", {
				organizationId: "org2",
				requireStepUp: true,
			}),
		);
		const inOrg1 = await project("org1");
		const inOrg2 = await project("org2");
		const later = await project("org1");
		const fresh = await signIn(t, "admin@example.test");
		await removeProject(t, fresh, inOrg1.projectId);
		await removeProject(t, fresh, inOrg2.projectId);
		expect(await grants(t)).toEqual([]);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		await expect(removeProject(t, fresh, later.projectId)).rejects.toThrow(
			stepUpRefusal,
		);
	});

	test("only a sign-in that checked a credential counts: not email verification's sign-in, not the session 2FA rotation leaves", async () => {
		const { t, project } = await scenario();
		const first = await project("org1");
		const second = await project("org1");

		// Turning 2FA on replaces the session; the new one checked nothing.
		const signedIn = await signIn(t, "admin@example.test");
		const { secret, session: rotated } = await enableTotp(t, signedIn);
		await expect(removeProject(t, rotated, first.projectId)).rejects.toThrow(
			stepUpRefusal,
		);

		// A password and the code: counts.
		const pending = await authFetch(t, "/sign-in/email", {
			body: { email: "admin@example.test", password: PASSWORD },
		});
		const cookie = withCookies("", pending);
		const verified = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret, Date.now() + 30_000) },
			cookie,
		});
		expect(verified.status).toBe(200);
		const twoFactorCookie = withCookies(cookie, verified);
		const current = (await (
			await authFetch(t, "/get-session", { cookie: twoFactorCookie })
		).json()) as { session: { id: string; userId: string } };
		await removeProject(
			t,
			{
				cookie: twoFactorCookie,
				sessionId: current.session.id,
				userId: current.session.userId,
			},
			first.projectId,
		);

		// Opening the email verification link signs in without a credential.
		const memberId = await createUser(t, "late@example.test", false);
		await addMember(t, "org1", memberId, "owner");
		process.env.LOG_AUTH_LINKS = "true";
		const logged = vi.spyOn(console, "log");
		const sent = await authFetch(t, "/send-verification-email", {
			body: { email: "late@example.test" },
		});
		expect(sent.status).toBe(200);
		const link = logged.mock.calls
			.map((call) => String(call[0]))
			.filter((line) => line.includes("auth.email"))
			.map((line) => JSON.parse(line) as { url: string })
			.at(-1)?.url;
		logged.mockRestore();
		delete process.env.LOG_AUTH_LINKS;
		const url = new URL(link ?? "");
		const opened = await t.fetch(`${url.pathname}${url.search}`, {
			headers: { Origin: AUTH_SITE },
		});
		const linkCookie = withCookies("", opened);
		const linkSession = (await (
			await authFetch(t, "/get-session", { cookie: linkCookie })
		).json()) as { session: { id: string; userId: string } };
		expect(linkSession.session.userId).toBe(memberId);
		// Nor for the account's own sign-in changes.
		const changeEmail = await authFetch(t, "/change-email", {
			body: { newEmail: "elsewhere@example.test" },
			cookie: linkCookie,
		});
		expect(changeEmail.status).toBe(403);
		await expect(
			removeProject(
				t,
				{
					cookie: linkCookie,
					sessionId: linkSession.session.id,
					userId: memberId,
				},
				second.projectId,
			),
		).rejects.toThrow(stepUpRefusal);

		// A passkey sign-in counts.
		const passkey = await createPasskey(t, memberId, "bGF0ZS1rZXk");
		const byPasskey = await usePasskey(t, passkey, "");
		expect(byPasskey.status).toBe(200);
		const passkeyCookie = withCookies("", byPasskey);
		const passkeySession = (await (
			await authFetch(t, "/get-session", { cookie: passkeyCookie })
		).json()) as { session: { id: string } };
		await removeProject(
			t,
			{
				cookie: passkeyCookie,
				sessionId: passkeySession.session.id,
				userId: memberId,
			},
			second.projectId,
		);
	});

	test("a duplicate grant or setting row (two concurrent writes) breaks nothing", async () => {
		const { t, adminId, session, project } = await scenario();
		const { projectId } = await project("org1");
		await t.run(async (ctx) => {
			await ctx.db.insert("organizationSecurity", {
				organizationId: "org1",
				requireStepUp: true,
			});
			for (let i = 0; i < 2; i++) {
				await ctx.db.insert("stepUpGrants", {
					sessionId: session.sessionId,
					userId: adminId,
					organizationId: "org1",
					method: "password",
					expiresAt: Date.now() - 1,
				});
			}
		});
		await expect(removeProject(t, session, projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		expect((await stepUpWithPassword(t, session, "org1")).status).toBe(200);
		await removeProject(t, session, projectId);
		expect(
			await asSession(t, session).query(api.security.settings, {
				organizationId: "org1",
			}),
		).toEqual({ requireStepUp: true });
	});

	test("inviting someone through the sign-in system asks too", async () => {
		const { t, session } = await scenario();
		// A new organization asks under the root organization's (org1)
		// setting.
		expect((await stepUpWithPassword(t, session, "org1")).status).toBe(200);
		const created = await authFetch(t, "/organization/create", {
			body: { name: "Acme", slug: "acme" },
			cookie: session.cookie,
		});
		const { id: organizationId } = (await created.json()) as { id: string };
		await t.run((ctx) =>
			ctx.db.insert("organizationSecurity", {
				organizationId,
				requireStepUp: true,
			}),
		);
		const invite = () =>
			authFetch(t, "/organization/invite-member", {
				body: { email: "guest@example.test", role: "admin", organizationId },
				cookie: session.cookie,
			});
		const refused = await invite();
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ code: STEP_UP_REQUIRED });
		expect((await stepUpWithPassword(t, session, organizationId)).status).toBe(
			200,
		);
		expect((await invite()).status).toBe(200);
	});

	test("signed-in authenticator checks are limited per account, with or without the step-up header, whatever cookies come along", async () => {
		const { t, session: signedIn } = await scenario();
		const { secret, session } = await enableTotp(t, signedIn);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const statuses: number[] = [];
		for (let i = 0; i < 12; i++) {
			statuses.push(
				(
					await authFetch(t, "/two-factor/verify-totp", {
						body: { code: await wrongCode(secret, 100 + i) },
						// Junk pending sign-in cookies, a new one each time.
						cookie: `${session.cookie}; better-auth.two_factor=junk${i}`,
					})
				).status,
			);
		}
		expect(statuses).toContain(429);
		expect(
			statuses.filter((status) => status !== 429).length,
		).toBeLessThanOrEqual(10);
		const withHeader = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret) },
			cookie: session.cookie,
			headers: { "x-panara-cloud-step-up": "org1" },
		});
		expect(withHeader.status).toBe(429);
		expect(await grants(t)).toEqual([]);
		const failures = (await auditRows(t)).filter(
			(row) => row.action === "auth.two_factor_failed",
		);
		expect(failures.length).toBeGreaterThan(0);
		expect(failures[0]).toMatchObject({ outcome: "failed", actorType: "user" });
	});

	test("a code that checked out once can't confirm a step-up", async () => {
		const { t, session: signedIn } = await scenario();
		const { secret, session } = await enableTotp(t, signedIn);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const code = await totpCode(secret);
		const plain = await authFetch(t, "/two-factor/verify-totp", {
			body: { code },
			cookie: session.cookie,
		});
		expect(plain.status).toBe(200);
		const replay = await authFetch(t, "/two-factor/verify-totp", {
			body: { code },
			cookie: session.cookie,
			headers: { "x-panara-cloud-step-up": "org1" },
		});
		expect(replay.status).toBe(401);
		expect(await grants(t)).toEqual([]);
		const next = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret, Date.now() + 30_000) },
			cookie: session.cookie,
			headers: { "x-panara-cloud-step-up": "org1" },
		});
		expect(next.status).toBe(200);
		expect(await grants(t)).toHaveLength(1);
	});

	test("a forged pending sign-in cookie gets no limit of its own and no sign-in proof", async () => {
		const { t, session } = await scenario();
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push(
				(
					await authFetch(t, "/two-factor/verify-totp", {
						body: { code: "123456" },
						cookie: `better-auth.two_factor=forged${i}`,
						headers: viaProxy("198.51.100.20"),
					})
				).status,
			);
		}
		expect(statuses.slice(0, 10)).not.toContain(429);
		expect(statuses[10]).toBe(429);

		// Turning 2FA on with a forged pending cookie alongside the session:
		// the replacement session checked no credential.
		const enable = await authFetch(t, "/two-factor/enable", {
			body: { password: PASSWORD },
			cookie: session.cookie,
		});
		const { totpURI } = (await enable.json()) as { totpURI: string };
		const secret = new URL(totpURI).searchParams.get("secret") ?? "";
		const proofsBefore = (
			await t.run((ctx) => ctx.db.query("signInProofs").collect())
		).length;
		const verify = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret) },
			cookie: `${session.cookie}; better-auth.two_factor=forged`,
		});
		expect(verify.status).toBe(200);
		expect(
			(await t.run((ctx) => ctx.db.query("signInProofs").collect())).length,
		).toBe(proofsBefore);
		const enabled = () =>
			auditRows(t).then(
				(rows) =>
					rows.filter((row) => row.action === "auth.two_factor_enable").length,
			);
		expect(await enabled()).toBe(1);
		// A later check of the (already enabled) second factor enables nothing.
		const rotated = withCookies(session.cookie, verify);
		const again = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret, Date.now() + 30_000) },
			cookie: rotated,
		});
		expect(again.status).toBe(200);
		expect(await enabled()).toBe(1);
	});

	test("a stolen session guesses the password no faster through other endpoints", async () => {
		const { t, session } = await scenario();
		const statuses: number[] = [];
		const attempts = [
			(i: number) =>
				authFetch(t, "/change-password", {
					body: {
						currentPassword: `guess-${i}-xxxxxxxx`,
						newPassword: "another long password 1",
					},
					cookie: session.cookie,
				}),
			(i: number) =>
				authFetch(t, "/two-factor/enable", {
					body: { password: `guess-b-${i}-xxxxxxxx` },
					cookie: session.cookie,
				}),
			(i: number) =>
				authFetch(t, "/two-factor/get-totp-uri", {
					body: { password: `guess-c-${i}-xxxxxxxx` },
					cookie: session.cookie,
				}),
			(i: number) =>
				stepUpWithPassword(t, session, "org1", `guess-d-${i}-xxxxxxxx`),
		];
		for (let i = 0; i < 10; i++) {
			statuses.push(
				(
					await (
						attempts[i % attempts.length] as (n: number) => Promise<Response>
					)(i)
				).status,
			);
		}
		expect(statuses).not.toContain(429);
		for (const attempt of attempts) {
			expect((await attempt(99)).status).toBe(429);
		}
	});

	test("a malformed code is not claimed, so it can't burn the real one", async () => {
		const { t, session: signedIn } = await scenario();
		const { secret, session } = await enableTotp(t, signedIn);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const code = await totpCode(secret);
		const header = { "x-panara-cloud-step-up": "org1" };
		const padded = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: ` ${code}` },
			cookie: session.cookie,
			headers: header,
		});
		expect(padded.status).not.toBe(200);
		const real = await authFetch(t, "/two-factor/verify-totp", {
			body: { code },
			cookie: session.cookie,
			headers: header,
		});
		expect(real.status).toBe(200);
		expect(await grants(t)).toHaveLength(1);
	});

	test("adding a passkey needs a credential sign-in or a step-up, like removing one", async () => {
		const { t, session } = await scenario();
		const fresh = await signIn(t, "admin@example.test");
		expect(
			(
				await authFetch(t, "/passkey/generate-register-options", {
					cookie: fresh.cookie,
				})
			).status,
		).toBe(200);
		// The same session without its sign-in proof (as after an email
		// verification link) is refused until it confirms.
		await t.run(async (ctx) => {
			for (const proof of await ctx.db.query("signInProofs").collect()) {
				await ctx.db.delete("signInProofs", proof._id);
			}
		});
		const refused = await authFetch(t, "/passkey/generate-register-options", {
			cookie: fresh.cookie,
		});
		expect(refused.status).toBe(403);
		expect((await stepUpWithPassword(t, fresh)).status).toBe(200);
		expect(
			(
				await authFetch(t, "/passkey/generate-register-options", {
					cookie: fresh.cookie,
				})
			).status,
		).toBe(200);
		void session;
	});

	test("terminals and file browsers end when their sign-in is signed out or revoked", async () => {
		const { t, adminId, session } = await scenario();
		// org2 doesn't ask for a step-up: this is about ending streams.
		const serverId = await addServer(t, "org2");
		const other = await signIn(t, "admin@example.test");
		const third = await signIn(t, "admin@example.test");
		const open = (from: Session) =>
			asSession(t, from).action(api.live.sessions.open, {
				request: { kind: "hostTerminal", organizationId: "org2", serverId },
			});
		const mine = await open(session);
		const theirs = await open(other);
		const third1 = await open(third);
		const status = async (id: Id<"liveSessions">) =>
			(await t.run((ctx) => ctx.db.get("liveSessions", id)))?.status;
		// Signing the other devices out from the account page.
		await asSession(t, session).mutation(api.account.revokeOtherSessions, {});
		expect(await status(theirs.sessionId)).toBe("closed");
		expect(await status(third1.sessionId)).toBe("closed");
		expect(await status(mine.sessionId)).toBe("pending");
		// Signing out through the sign-in system.
		const later = await open(session);
		const out = await authFetch(t, "/sign-out", {
			body: {},
			cookie: session.cookie,
		});
		expect(out.status).toBe(200);
		expect(await status(mine.sessionId)).toBe("closed");
		expect(await status(later.sessionId)).toBe("closed");
		void adminId;
	});

	test("changing the password with 'sign out other devices' ends their terminals, not this sign-in's", async () => {
		const { t, session } = await scenario();
		const serverId = await addServer(t, "org2");
		const stolen = await signIn(t, "admin@example.test");
		const open = (from: Session) =>
			asSession(t, from).action(api.live.sessions.open, {
				request: { kind: "hostTerminal", organizationId: "org2", serverId },
			});
		const theirs = await open(stolen);
		const mine = await open(session);
		const changed = await authFetch(t, "/change-password", {
			body: {
				currentPassword: PASSWORD,
				newPassword: "a brand new long password 1",
				revokeOtherSessions: true,
			},
			cookie: session.cookie,
		});
		expect(changed.status).toBe(200);
		const status = async (id: Id<"liveSessions">) =>
			(await t.run((ctx) => ctx.db.get("liveSessions", id)))?.status;
		expect(await status(theirs.sessionId)).toBe("closed");
		expect(await status(mine.sessionId)).toBe("pending");
	});

	test("/verify-password is off: a stolen session can't guess there either", async () => {
		const { t, session } = await scenario();
		for (let i = 0; i < 12; i++) {
			await stepUpWithPassword(t, session, "org1", `wrong-guess-${i}-xxxxxx`);
		}
		for (const password of ["guess-xxxxxxxxxx", PASSWORD]) {
			const response = await authFetch(t, "/verify-password", {
				body: { password },
				cookie: session.cookie,
			});
			expect(response.status).toBe(404);
		}
	});

	test("a step-up lets an older session add a passkey", async () => {
		const { t, session } = await scenario();
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const before = await authFetch(t, "/passkey/generate-register-options", {
			cookie: session.cookie,
		});
		expect(before.status).toBe(403);
		expect(((await before.json()) as { code: string }).code).toBe(
			"SESSION_NOT_FRESH",
		);
		expect((await stepUpWithPassword(t, session)).status).toBe(200);
		const after = await authFetch(t, "/passkey/generate-register-options", {
			cookie: session.cookie,
		});
		expect(after.status).toBe(200);
	});

	test("another user's fresh session doesn't count for them", async () => {
		const { t, project } = await scenario();
		const { projectId } = await project("org1");
		const otherId = await addAccount(t, "other@example.test", "Other");
		await addMember(t, "org1", otherId, "owner");
		const fresh = await signIn(t, "admin@example.test");
		await expect(
			removeProject(t, { ...fresh, userId: otherId }, projectId),
		).rejects.toThrow(stepUpRefusal);
		await removeProject(t, fresh, projectId);
	});

	test("organizations that didn't turn it on, and API keys, are not asked", async () => {
		const { t, adminId, session, project } = await scenario();
		const inOrg2 = await project("org2");
		await removeProject(t, session, inOrg2.projectId);
		const inOrg1 = await project("org1");
		await asApiKey(t, adminId, "org1").mutation(api.projects.remove, {
			projectId: inOrg1.projectId,
		});
		const viaKey = (await auditRows(t)).find(
			(row) => row.action === "project.delete" && row.actorType === "apiKey",
		);
		expect(viaKey).toMatchObject({
			organizationId: "org1",
			actorUserId: adminId,
		});
	});

	test("a step-up is refused for an organization the user isn't an active member of", async () => {
		const { t, adminId, session } = await scenario();
		const response = await stepUpWithPassword(t, session, "org3");
		expect(response.status).toBe(403);
		await t.run(async (ctx) => {
			const membership = await ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", "org1").eq("userId", adminId),
				)
				.unique();
			if (membership) {
				await ctx.db.patch("memberships", membership._id, {
					deactivated: true,
				});
			}
		});
		expect((await stepUpWithPassword(t, session, "org1")).status).toBe(403);
		expect(await grants(t)).toEqual([]);
	});

	test("without a session nothing can be confirmed", async () => {
		const { t } = await scenario();
		const response = await authFetch(t, "/step-up/password", {
			body: { password: "correct horse battery", organizationId: "org1" },
		});
		expect(response.status).toBe(401);
		expect(
			(
				await authFetch(t, "/two-factor/verify-totp", {
					body: { code: "123456" },
					headers: { "x-panara-cloud-step-up": "org1" },
				})
			).status,
		).toBe(401);
		expect(await grants(t)).toEqual([]);
	});

	test("guessing is limited per account", async () => {
		const { t, session } = await scenario();
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push(
				(await stepUpWithPassword(t, session, "org1", `wrong password ${i}`))
					.status,
			);
		}
		expect(statuses.slice(0, 10)).not.toContain(429);
		expect(statuses[10]).toBe(429);
	});

	test("an authenticator code confirms the session it is sent with", async () => {
		const { t, session: signedIn, project } = await scenario();
		const { projectId } = await project("org1");
		const { secret, session } = await enableTotp(t, signedIn);
		// Turning 2FA on started a new session.
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const header = { "x-panara-cloud-step-up": "org1" };
		const wrong = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: "000000" },
			cookie: session.cookie,
			headers: header,
		});
		expect(wrong.status).toBe(401);
		await expect(removeProject(t, session, projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		const ok = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: await totpCode(secret) },
			cookie: session.cookie,
			headers: header,
		});
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ stepUp: true });
		await removeProject(t, session, projectId);
		const outcomes = (await auditRows(t))
			.filter((row) => row.action === "auth.step_up")
			.map((row) => `${row.details?.method}:${row.outcome}`);
		expect(outcomes).toEqual(["totp:failed", "totp:success"]);
	});

	test("an authenticator code can't confirm an account without two-factor", async () => {
		const { t, session } = await scenario();
		const response = await authFetch(t, "/two-factor/verify-totp", {
			body: { code: "123456" },
			cookie: session.cookie,
			headers: { "x-panara-cloud-step-up": "org1" },
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ code: "TOTP_NOT_ENABLED" });
	});

	test("a passkey confirms the session without signing in again", async () => {
		const { t, adminId, session, project } = await scenario();
		const { projectId } = await project("org1");
		const passkey = await createPasskey(t, adminId, "YWRtaW4ta2V5");
		const sessionsOf = () =>
			t.run((ctx) =>
				ctx.runQuery(components.betterAuth.account.listSessions, {
					userId: adminId,
				}),
			);
		const before = await sessionsOf();
		const response = await usePasskey(t, passkey, session.cookie, {
			"x-panara-cloud-step-up": "org1",
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ stepUp: true });
		// No new session leaves: the browser keeps the one it confirmed.
		expect(
			(response.headers.getSetCookie?.() ?? []).filter((c) =>
				c.includes("session_token"),
			),
		).toEqual([]);
		expect((await sessionsOf()).map((s) => s.id)).toEqual(
			before.map((s) => s.id),
		);
		await removeProject(t, session, projectId);
		const signIns = (await auditRows(t)).filter(
			(row) =>
				row.action === "auth.sign_in" && row.details?.method === "passkey",
		);
		expect(signIns).toEqual([]);
	});

	test("another account's passkey confirms nothing", async () => {
		const { t, adminId, session, project } = await scenario();
		const { projectId } = await project("org1");
		const otherId = await addAccount(t, "other@example.test", "Other");
		await addMember(t, "org1", otherId, "member");
		const theirs = await createPasskey(t, otherId, "b3RoZXIta2V5");
		const response = await usePasskey(t, theirs, session.cookie, {
			"x-panara-cloud-step-up": "org1",
		});
		expect(response.status).toBe(401);
		expect(
			(response.headers.getSetCookie?.() ?? []).filter((c) =>
				c.includes("session_token"),
			),
		).toEqual([]);
		await expect(removeProject(t, session, projectId)).rejects.toThrow(
			stepUpRefusal,
		);
		const failure = (await auditRows(t)).find(
			(row) => row.action === "auth.step_up",
		);
		expect(failure).toMatchObject({
			outcome: "failed",
			accountUserId: adminId,
			details: { method: "passkey", reason: "other_account" },
		});
		// The session the other passkey would have opened is gone.
		const theirSessions = await t.run((ctx) =>
			ctx.runQuery(components.betterAuth.account.listSessions, {
				userId: otherId,
			}),
		);
		expect(theirSessions).toEqual([]);
	});

	test("the setting itself: changing it always needs a step-up, by an owner or admin", async () => {
		const { t, adminId, session } = await scenario();
		const asAdmin = asSession(t, session);
		await expect(
			asAdmin.mutation(api.security.setRequireStepUp, {
				organizationId: "org2",
				enabled: true,
			}),
		).rejects.toThrow(stepUpRefusal);
		expect((await stepUpWithPassword(t, session, "org2")).status).toBe(200);
		await asAdmin.mutation(api.security.setRequireStepUp, {
			organizationId: "org2",
			enabled: true,
		});
		expect(
			await asAdmin.query(api.security.settings, { organizationId: "org2" }),
		).toEqual({ requireStepUp: true });
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		await expect(
			asAdmin.mutation(api.security.setRequireStepUp, {
				organizationId: "org2",
				enabled: false,
			}),
		).rejects.toThrow(stepUpRefusal);
		expect((await stepUpWithPassword(t, session, "org2")).status).toBe(200);
		await asAdmin.mutation(api.security.setRequireStepUp, {
			organizationId: "org2",
			enabled: false,
		});
		const memberId = await addAccount(t, "member@example.test", "Member");
		await addMember(t, "org2", memberId, "member");
		const member = await signIn(t, "member@example.test");
		expect((await stepUpWithPassword(t, member, "org2")).status).toBe(200);
		await expect(
			asSession(t, member).mutation(api.security.setRequireStepUp, {
				organizationId: "org2",
				enabled: true,
			}),
		).rejects.toThrow(/organization.update permission/);
		await expect(
			asApiKey(t, adminId, "org2").mutation(api.security.setRequireStepUp, {
				organizationId: "org2",
				enabled: true,
			}),
		).rejects.toThrow(/signed-in user/);
		const changes = (await auditRows(t))
			.filter((row) => row.action === "organization.security_update")
			.map((row) => row.details?.requireStepUp);
		expect(changes).toEqual([true, false]);
	});
});
