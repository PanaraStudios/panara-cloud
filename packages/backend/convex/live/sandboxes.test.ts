import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { API_KEY_NOT_ALLOWED, API_KEY_WRONG_ORGANIZATION } from "../lib/access";
import {
	addAgent,
	addMember,
	asAgent,
	asApiKey,
	asUser,
	setup,
	type TestConvex,
} from "../test.setup";
import { revokeLiveSessions } from "./revoke";

afterEach(() => {
	vi.useRealTimers();
});

const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "alice", "owner");
	await addMember(t, "org1", "bob", "admin");
	await addMember(t, "org1", "mallory", "member");
	await addMember(t, "org1", "mia", "member");
	await addMember(t, "org2", "eve", "owner");
	return t;
};

const ENV = "API_KEY=very-secret-value";

const createSandbox = async (t: TestConvex, user = "bob") =>
	await asUser(t, user).action(api.live.sandboxes.create, {
		organizationId: "org1",
		template: "python",
		timeoutMs: 60_000,
		envVars: ENV,
	});

const startSandbox = async (t: TestConvex, sandboxId: Id<"sandboxes">) => {
	const agentId = await addAgent(t);
	const agent = asAgent(t, agentId);
	const claim = await agent.mutation(api.agent.claimNext, {});
	if (claim?.spec.kind !== "live.sandboxCreate") {
		throw new Error("expected a sandboxCreate claim");
	}
	const lease = { jobId: claim.jobId, leaseId: claim.leaseId };
	const context = await agent.query(api.live.agent.getSandboxContext, lease);
	expect(context).toMatchObject({
		sandboxId,
		image: "python:3.13-slim",
		user: "1000:1000",
		workdir: "/home/user",
		networkMode: "isolated",
		env: ENV,
	});
	expect(
		await agent.mutation(api.live.agent.reportSandboxStarted, {
			...lease,
			containerId: "c0ffee",
		}),
	).toBe(true);
	await agent.mutation(api.agent.complete, {
		...lease,
		result: { kind: "none" },
	});
	return agent;
};

const jobKinds = (t: TestConvex) =>
	t.run(async (ctx) =>
		(await ctx.db.query("jobs").collect()).map((job) => job.spec.kind),
	);

describe("sandboxes", () => {
	test("templates list the sandbox images for signed-in users", async () => {
		const t = await seed();
		const templates = await asUser(t, "mallory").query(
			api.live.sandboxes.templates,
			{},
		);
		expect(templates.find((entry) => entry.name === "python")).toEqual({
			name: "python",
			image: "python:3.13-slim",
			description: "Python 3.13 (pip available)",
		});
		expect(templates).toHaveLength(11);
		await expect(t.query(api.live.sandboxes.templates, {})).rejects.toThrow();
	});

	test("create keeps env encrypted and queues the container job", async () => {
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		const row = await t.run((ctx) => ctx.db.get("sandboxes", sandboxId));
		expect(row).toMatchObject({
			status: "creating",
			image: "python:3.13-slim",
			createdBy: "bob",
			hasEnv: true,
		});
		const secrets = await t.run((ctx) => ctx.db.query("secrets").collect());
		expect(secrets.map((s) => s.kind)).toEqual(["live.sandboxEnv"]);
		expect(JSON.stringify(secrets)).not.toContain("very-secret-value");
		expect(await jobKinds(t)).toEqual(["live.sandboxCreate"]);

		const listed = await asUser(t, "alice").query(api.live.sandboxes.list, {
			organizationId: "org1",
		});
		expect(listed.map((s) => s._id)).toEqual([sandboxId]);
		expect(JSON.stringify(listed)).not.toContain("very-secret-value");
	});

	test("validates input and refuses other organizations", async () => {
		const t = await seed();
		await expect(
			asUser(t, "mallory").action(api.live.sandboxes.create, {
				organizationId: "org1",
				template: "alpine",
			}),
		).rejects.toThrow(/sandbox\.create/);
		await expect(
			asUser(t, "mallory").query(api.live.sandboxes.list, {
				organizationId: "org1",
			}),
		).rejects.toThrow(/sandbox\.read/);
		await expect(
			asUser(t, "bob").action(api.live.sandboxes.create, {
				organizationId: "org1",
			}),
		).rejects.toThrow(/template or image/);
		await expect(
			asUser(t, "bob").action(api.live.sandboxes.create, {
				organizationId: "org1",
				image: "alpine; rm -rf /",
			}),
		).rejects.toThrow(/image reference/);
		await expect(
			asUser(t, "bob").action(api.live.sandboxes.create, {
				organizationId: "org1",
				template: "alpine",
				workdir: "../etc",
			}),
		).rejects.toThrow(/absolute path/);
		await expect(
			asUser(t, "eve").action(api.live.sandboxes.create, {
				organizationId: "org1",
				template: "alpine",
			}),
		).rejects.toThrow(/Not a member/);
		const { sandboxId } = await createSandbox(t);
		expect(
			await asUser(t, "eve")
				.query(api.live.sandboxes.get, { sandboxId })
				.catch((e: Error) => e.message),
		).toMatch(/Not a member/);
		await expect(
			asUser(t, "eve").action(api.live.sessions.open, {
				request: { kind: "sandbox", sandboxId },
			}),
		).rejects.toThrow(/Not a member/);
	});

	test("sessions need a running sandbox; activity extends the idle timeout", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		await expect(
			asUser(t, "bob").action(api.live.sessions.open, {
				request: { kind: "sandbox", sandboxId },
			}),
		).rejects.toThrow(/Sandbox is creating/);

		const agent = await startSandbox(t, sandboxId);
		const started = await t.run((ctx) => ctx.db.get("sandboxes", sandboxId));
		expect(started).toMatchObject({ status: "running", containerId: "c0ffee" });
		const firstExpiry = started?.expiresAt ?? 0;

		const { token, sessionId } = await asUser(t, "bob").action(
			api.live.sessions.open,
			{ request: { kind: "sandbox", sandboxId } },
		);
		const redeemed = await agent.mutation(api.live.agent.redeem, { token });
		expect(redeemed?.extra).toEqual({
			type: "sandbox",
			sandboxId,
			containerId: "c0ffee",
			user: "1000:1000",
			workdir: "/home/user",
		});

		vi.advanceTimersByTime(30_000);
		expect(
			await agent.mutation(api.live.agent.touchSandbox, { sessionId }),
		).toBe(true);
		const touched = await t.run((ctx) => ctx.db.get("sandboxes", sandboxId));
		expect(touched?.expiresAt).toBeGreaterThanOrEqual(firstExpiry + 29_000);

		// The check scheduled for the old expiry reschedules instead of killing.
		vi.advanceTimersByTime(35_000);
		await t.mutation(internal.live.sandboxes.checkExpiry, { sandboxId });
		expect(
			(await t.run((ctx) => ctx.db.get("sandboxes", sandboxId)))?.status,
		).toBe("running");

		vi.advanceTimersByTime(30_000);
		await t.mutation(internal.live.sandboxes.checkExpiry, { sandboxId });
		const expired = await t.run((ctx) => ctx.db.get("sandboxes", sandboxId));
		expect(expired).toMatchObject({ status: "killed" });
		expect(await jobKinds(t)).toContain("live.sandboxKill");
		expect(
			await agent.mutation(api.live.agent.touchSandbox, { sessionId }),
		).toBe(false);
	});

	test("the scheduled expiry check fires on its own", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		await startSandbox(t, sandboxId);
		vi.advanceTimersByTime(61_000);
		await t.finishInProgressScheduledFunctions();
		vi.runOnlyPendingTimers();
		await t.finishInProgressScheduledFunctions();
		const row = await t.run((ctx) => ctx.db.get("sandboxes", sandboxId));
		expect(row?.status).toBe("killed");
	});

	test("creation stuck for ten minutes becomes an error", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		vi.advanceTimersByTime(10 * 60 * 1000 + 1);
		await t.mutation(internal.live.sandboxes.checkExpiry, { sandboxId });
		const row = await t.run((ctx) => ctx.db.get("sandboxes", sandboxId));
		expect(row).toMatchObject({ status: "error" });
	});

	test("admins kill or remove; members have no sandbox access", async () => {
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		await startSandbox(t, sandboxId);
		await expect(
			asUser(t, "mia").mutation(api.live.sandboxes.kill, { sandboxId }),
		).rejects.toThrow(/sandbox\.create/);
		await asUser(t, "alice").mutation(api.live.sandboxes.updateTimeout, {
			sandboxId,
			timeoutMs: 120_000,
		});
		await asUser(t, "bob").mutation(api.live.sandboxes.kill, {
			sandboxId,
		});
		expect(
			(await t.run((ctx) => ctx.db.get("sandboxes", sandboxId)))?.status,
		).toBe("killed");
		await asUser(t, "alice").mutation(api.live.sandboxes.remove, {
			sandboxId,
		});
		expect(await t.run((ctx) => ctx.db.get("sandboxes", sandboxId))).toBeNull();
		expect(await t.run((ctx) => ctx.db.query("secrets").collect())).toEqual([]);
		const kinds = await jobKinds(t);
		expect(kinds.filter((k) => k === "live.sandboxKill").length).toBe(2);
		expect(kinds).toContain("live.sandboxSetTimeout");
	});

	test("a sandbox killed while starting reports back so the agent cleans up", async () => {
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		const agent = asAgent(t, await addAgent(t));
		const claim = await agent.mutation(api.agent.claimNext, {});
		if (!claim) throw new Error("expected a claim");
		await asUser(t, "bob").mutation(api.live.sandboxes.kill, {
			sandboxId,
		});
		expect(
			await agent.mutation(api.live.agent.reportSandboxStarted, {
				jobId: claim.jobId,
				leaseId: claim.leaseId,
				containerId: "late",
			}),
		).toBe(false);
		await expect(
			agent.query(api.live.agent.getSandboxContext, {
				jobId: claim.jobId,
				leaseId: "wrong",
			}),
		).rejects.toThrow(/Lease lost/);
	});
});

const addKey = (
	t: TestConvex,
	userId: string,
	organizationId: string,
	expiresAt?: number,
	sandbox = true,
) =>
	t.run(async (ctx) => {
		const apiKeyId = await ctx.db.insert("apiKeys", {
			organizationId,
			userId,
			name: "ci",
			prefix: "pc_",
			hash: `hash-${userId}-${organizationId}`,
			expiresAt,
		});
		if (sandbox) await ctx.db.insert("apiKeySandboxAccess", { apiKeyId });
		return apiKeyId;
	});

describe("sandbox sessions for API keys", () => {
	const keyCreates = (key: ReturnType<typeof asApiKey>) =>
		key.action(api.live.sandboxes.create, {
			organizationId: "org1",
			template: "python",
			timeoutMs: 60_000,
			envVars: ENV,
		});

	test("a key opens a session on its organization's running sandbox, for that sandbox only", async () => {
		const t = await seed();
		const apiKeyId = await addKey(t, "bob", "org1");
		const key = asApiKey(t, "bob", "org1", apiKeyId);
		const { sandboxId } = await keyCreates(key);
		await expect(
			key.action(api.live.sandboxes.openSession, { sandboxId }),
		).rejects.toThrow(/Sandbox is creating/);

		const agent = await startSandbox(t, sandboxId);
		const before = Date.now();
		const opened = await key.action(api.live.sandboxes.openSession, {
			sandboxId,
		});
		expect(opened.path).toBe(`/live?token=${opened.token}`);
		expect(opened.url).toBeNull();
		expect(opened.expiresAt).toBeGreaterThanOrEqual(before + 60_000);
		expect(opened.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
		const row = await t.run((ctx) =>
			ctx.db.get("liveSessions", opened.sessionId),
		);
		expect(row).toMatchObject({
			organizationId: "org1",
			userId: "bob",
			kind: "sandbox",
			request: { kind: "sandbox", sandboxId },
			status: "pending",
		});
		expect(
			await t.run((ctx) => ctx.db.query("liveSessionKeys").collect()),
		).toMatchObject([{ liveSessionId: opened.sessionId, apiKeyId }]);
		expect(JSON.stringify(row)).not.toContain(opened.token);
		const audit = await t.run((ctx) => ctx.db.query("auditEvents").collect());
		expect(audit.find((e) => e.action === "terminal.open")).toMatchObject({
			actorType: "apiKey",
			targetType: "sandbox",
			targetId: sandboxId,
		});

		const redeemed = await agent.mutation(api.live.agent.redeem, {
			token: opened.token,
		});
		expect(redeemed).toMatchObject({
			byApiKey: true,
			request: { kind: "sandbox", sandboxId },
			extra: { type: "sandbox", sandboxId, containerId: "c0ffee" },
		});
		await expect(
			agent.mutation(api.live.agent.redeem, { token: opened.token }),
		).rejects.toThrow(/Invalid or used token/);
		expect(
			await agent.mutation(api.live.agent.touchSandbox, {
				sessionId: opened.sessionId,
			}),
		).toBe(true);

		// A browser session is not marked as a key's.
		const browser = await asUser(t, "bob").action(
			api.live.sandboxes.openSession,
			{ sandboxId },
		);
		expect(
			await agent.mutation(api.live.agent.redeem, { token: browser.token }),
		).toMatchObject({ byApiKey: false });
	});

	test("a key is refused other organizations' sandboxes, stopped and missing ones, and every other session kind", async () => {
		const t = await seed();
		await addMember(t, "org2", "bob", "owner");
		const key = asApiKey(t, "bob", "org1", await addKey(t, "bob", "org1"));
		const { sandboxId } = await createSandbox(t);
		await startSandbox(t, sandboxId);

		const elsewhere = asApiKey(
			t,
			"bob",
			"org2",
			await addKey(t, "bob", "org2"),
		);
		await expect(
			elsewhere.action(api.live.sandboxes.openSession, { sandboxId }),
		).rejects.toThrow(API_KEY_WRONG_ORGANIZATION);
		const eve = asApiKey(t, "eve", "org2", await addKey(t, "eve", "org2"));
		await expect(
			eve.action(api.live.sandboxes.openSession, { sandboxId }),
		).rejects.toThrow(API_KEY_WRONG_ORGANIZATION);
		const mia = asApiKey(t, "mia", "org1", await addKey(t, "mia", "org1"));
		await expect(
			mia.action(api.live.sandboxes.openSession, { sandboxId }),
		).rejects.toThrow(/sandbox\.create/);

		for (const request of [
			{ kind: "hostTerminal", organizationId: "org1" },
			{ kind: "accessLog", organizationId: "org1" },
		] as const) {
			await expect(
				key.action(api.live.sessions.open, { request }),
			).rejects.toThrow(API_KEY_NOT_ALLOWED);
		}

		await asUser(t, "bob").mutation(api.live.sandboxes.kill, { sandboxId });
		await expect(
			key.action(api.live.sandboxes.openSession, { sandboxId }),
		).rejects.toThrow(/Sandbox is killed/);
		await asUser(t, "bob").mutation(api.live.sandboxes.remove, { sandboxId });
		await expect(
			key.action(api.live.sandboxes.openSession, { sandboxId }),
		).rejects.toThrow(/Sandbox not found/);
		expect(
			await t.run((ctx) => ctx.db.query("liveSessions").collect()),
		).toEqual([]);
	});

	test("a key's sessions end with the key, and so does the sandbox they ran in", async () => {
		vi.useFakeTimers();
		const t = await seed();
		const expiring = await addKey(t, "alice", "org1", Date.now() + 30_000);
		const revoked = await addKey(t, "bob", "org1");
		const { sandboxId } = await createSandbox(t);
		const agent = await startSandbox(t, sandboxId);
		const other = await createSandbox(t);
		await startSandbox(t, other.sandboxId);
		const open = async (
			apiKeyId: Id<"apiKeys">,
			user: string,
			id: Id<"sandboxes"> = sandboxId,
		) =>
			await asApiKey(t, user, "org1", apiKeyId).action(
				api.live.sandboxes.openSession,
				{ sandboxId: id },
			);

		const expiringSession = await open(expiring, "alice", other.sandboxId);
		await agent.mutation(api.live.agent.redeem, {
			token: expiringSession.token,
		});
		const used = await open(revoked, "bob");
		await agent.mutation(api.live.agent.redeem, { token: used.token });
		const unused = await open(revoked, "bob");

		await asUser(t, "bob").mutation(api.platform.apiKeys.revoke, {
			apiKeyId: revoked,
		});
		const session = (id: Id<"liveSessions">) =>
			t.run((ctx) => ctx.db.get("liveSessions", id));
		expect(await session(used.sessionId)).toMatchObject({
			status: "open",
			killRequested: true,
		});
		expect(await session(unused.sessionId)).toMatchObject({
			status: "closed",
			closeReason: "access revoked",
		});
		expect(await agent.query(api.live.agent.killRequests, {})).toEqual([
			used.sessionId,
		]);
		expect(
			await agent.mutation(api.live.agent.touchSandbox, {
				sessionId: used.sessionId,
			}),
		).toBe(false);
		// What the session started may outlive the stream; the sandbox goes.
		expect(
			(await t.run((ctx) => ctx.db.get("sandboxes", sandboxId)))?.status,
		).toBe("killed");

		expect(
			await agent.mutation(api.live.agent.touchSandbox, {
				sessionId: expiringSession.sessionId,
			}),
		).toBe(true);
		vi.advanceTimersByTime(31_000);
		expect(
			await agent.mutation(api.live.agent.touchSandbox, {
				sessionId: expiringSession.sessionId,
			}),
		).toBe(false);
		expect(
			(await t.run((ctx) => ctx.db.get("sandboxes", other.sandboxId)))?.status,
		).toBe("running");
	});

	test("a closed session drops its key link; only lasting revokes kill sandboxes", async () => {
		const t = await seed();
		const apiKeyId = await addKey(t, "bob", "org1");
		const { sandboxId } = await createSandbox(t);
		const agent = await startSandbox(t, sandboxId);
		const key = asApiKey(t, "bob", "org1", apiKeyId);
		const links = () =>
			t.run((ctx) => ctx.db.query("liveSessionKeys").collect());
		const first = await key.action(api.live.sandboxes.openSession, {
			sandboxId,
		});
		await agent.mutation(api.live.agent.redeem, { token: first.token });
		expect(await links()).toHaveLength(1);
		await agent.mutation(api.live.agent.closed, {
			sessionId: first.sessionId,
			reason: "client closed",
		});
		expect(await links()).toEqual([]);

		const status = async () =>
			(await t.run((ctx) => ctx.db.get("sandboxes", sandboxId)))?.status;
		const browser = await asUser(t, "bob").action(
			api.live.sandboxes.openSession,
			{ sandboxId },
		);
		await agent.mutation(api.live.agent.redeem, { token: browser.token });
		await t.run((ctx) =>
			revokeLiveSessions(ctx, { userId: "bob", organizationId: "org1" }),
		);
		expect(
			await t.run((ctx) => ctx.db.get("liveSessions", browser.sessionId)),
		).toMatchObject({ status: "open", killRequested: true });
		expect(await status()).toBe("running");
		await t.run((ctx) =>
			revokeLiveSessions(
				ctx,
				{ userId: "bob", organizationId: "org1" },
				{ killSandboxes: true },
			),
		);
		expect(await status()).toBe("killed");
	});

	test("a key without sandbox access opens no session, and the access goes with the key", async () => {
		const t = await seed();
		const { sandboxId } = await createSandbox(t);
		await startSandbox(t, sandboxId);
		const plain = await addKey(t, "bob", "org1", undefined, false);
		await expect(
			asApiKey(t, "bob", "org1", plain).action(api.live.sandboxes.openSession, {
				sandboxId,
			}),
		).rejects.toThrow(/can't run sandbox commands/);
		const allowed = await t.run((ctx) =>
			ctx.db.insert("apiKeys", {
				organizationId: "org1",
				userId: "bob",
				name: "sandbox",
				prefix: "pc_",
				hash: "hash-sandbox",
			}),
		);
		await t.run((ctx) =>
			ctx.db.insert("apiKeySandboxAccess", { apiKeyId: allowed }),
		);
		const listed = await asUser(t, "bob").query(api.platform.apiKeys.list, {
			organizationId: "org1",
		});
		expect(
			Object.fromEntries(listed.map((key) => [key._id, key.sandbox])),
		).toEqual({ [plain]: false, [allowed]: true });
		await asUser(t, "bob").mutation(api.platform.apiKeys.revoke, {
			apiKeyId: allowed,
		});
		expect(
			await t.run((ctx) => ctx.db.query("apiKeySandboxAccess").collect()),
		).toEqual([]);
	});

	test("a session's operations count against its key's limits", async () => {
		const t = await seed();
		const apiKeyId = await addKey(t, "bob", "org1");
		await t.run((ctx) =>
			ctx.db.patch("apiKeys", apiKeyId, {
				rateLimit: { timeWindowMs: 60_000, max: 2 },
			}),
		);
		const { sandboxId } = await createSandbox(t);
		const agent = await startSandbox(t, sandboxId);
		const opened = await asApiKey(t, "bob", "org1", apiKeyId).action(
			api.live.sandboxes.openSession,
			{ sandboxId },
		);
		await agent.mutation(api.live.agent.redeem, { token: opened.token });
		const touch = () =>
			agent.mutation(api.live.agent.touchSandbox, {
				sessionId: opened.sessionId,
			});
		expect(await touch()).toBe(true);
		expect(await touch()).toBe(true);
		expect(await touch()).toMatch(/^Rate limit exceeded; retry in \d+s$/);
		const session = await t.run((ctx) =>
			ctx.db.get("liveSessions", opened.sessionId),
		);
		expect(session).toMatchObject({ status: "open", killRequested: false });
	});
});

describe("monitoring alerts", () => {
	const settings = {
		refreshRate: 30,
		port: 4500,
		retentionDays: 2,
		cronJob: "0 0 * * *",
		thresholds: { cpu: 80, memory: 90 },
		containers: { refreshRate: 30, include: ["app-1"], exclude: [] },
	};

	test("configure is admin-only and the agent context carries the token", async () => {
		const t = await seed();
		await expect(
			asUser(t, "mallory").action(api.live.monitoring.configure, {
				organizationId: "org1",
				settings,
			}),
		).rejects.toThrow(/instance administrator|admin role/);
		await expect(
			asUser(t, "alice").action(api.live.monitoring.configure, {
				organizationId: "org1",
				settings: { ...settings, port: 80 },
			}),
		).rejects.toThrow(/Port/);
		await asUser(t, "alice").action(api.live.monitoring.configure, {
			organizationId: "org1",
			settings,
		});
		const jobId = await asUser(t, "alice").mutation(api.live.monitoring.setup, {
			organizationId: "org1",
		});
		const agent = asAgent(t, await addAgent(t));
		const claim = await agent.mutation(api.agent.claimNext, {});
		expect(claim?.jobId).toBe(jobId);
		const context = await agent.query(api.live.agent.getMonitoringContext, {
			jobId,
			leaseId: claim?.leaseId ?? "",
		});
		expect(context.metricsConfig.server).toMatchObject({
			type: "Panel",
			port: 4500,
			urlCallback: "http://site.test/live/monitoring/alert",
			thresholds: { cpu: 80, memory: 90 },
		});
		expect(context.metricsConfig.server.token).toMatch(/^[0-9a-f]{64}$/);
		const view = await asUser(t, "alice").query(api.live.monitoring.get, {
			organizationId: "org1",
		});
		expect(JSON.stringify(view)).not.toContain(
			context.metricsConfig.server.token,
		);
	});

	test("threshold callbacks dispatch serverThreshold once per cooldown", async () => {
		const t = await seed();
		await asUser(t, "alice").action(api.live.monitoring.configure, {
			organizationId: "org1",
			settings,
		});
		await asUser(t, "alice").mutation(api.live.monitoring.setup, {
			organizationId: "org1",
		});
		const agent = asAgent(t, await addAgent(t));
		const claim = await agent.mutation(api.agent.claimNext, {});
		const context = await agent.query(api.live.agent.getMonitoringContext, {
			jobId: claim?.jobId as Id<"jobs">,
			leaseId: claim?.leaseId ?? "",
		});
		const token = context.metricsConfig.server.token;
		const post = (body: unknown) =>
			t.fetch("/live/monitoring/alert", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
		const alert = {
			ServerType: "Panel",
			Type: "CPU",
			Value: 93.5,
			Threshold: 80,
			Message: "CPU usage (93.50%) exceeded threshold (80.00%)",
			Timestamp: new Date().toISOString(),
		};
		expect(
			(await post({ json: { ...alert, Token: "nope-nope" } })).status,
		).toBe(401);
		expect(
			(await post({ json: { ...alert, Type: "Disk", Token: token } })).status,
		).toBe(400);
		expect((await post({ json: { ...alert, Token: token } })).status).toBe(200);
		expect((await post({ json: { ...alert, Token: token } })).status).toBe(200);
		const config = await t.run((ctx) =>
			ctx.db.query("monitoringConfigs").first(),
		);
		expect(config?.lastAlerts?.cpu).toBeTypeOf("number");
		const dispatches = await t.run((ctx) =>
			ctx.db.system.query("_scheduled_functions").collect(),
		);
		expect(
			dispatches.filter((f) => f.name.includes("notifications")).length,
		).toBe(1);
	});
});
