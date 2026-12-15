import bcrypt from "bcryptjs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import {
	addAgent,
	addMember,
	asAgent,
	asUser,
	setup,
	type TestConvex,
} from "../test.setup";
import { DASHBOARD_AUTH_CAPABILITY } from "./traefikDashboard";

afterEach(() => {
	vi.useRealTimers();
});

// org1 is the first organization, so its owner and admins run the instance.
const setupInstance = async () => {
	const t = setup();
	await addMember(t, "org1", "alice", "owner");
	await addMember(t, "org1", "bob", "admin");
	await addMember(t, "org1", "mallory", "member");
	await addMember(t, "org2", "eve", "owner");
	await addMember(t, "org2", "erin", "member");
	return t;
};

const addServer = (t: TestConvex, organizationId: string) =>
	t.run((ctx) =>
		ctx.db.insert("servers", {
			organizationId,
			name: `server-${organizationId}`,
			ipAddress: "10.0.0.5",
			port: 22,
			username: "root",
			serverType: "deploy",
			buildsConcurrency: 1,
			enableDockerCleanup: false,
		}),
	);

const helloAgent = async (
	t: TestConvex,
	capabilities = [DASHBOARD_AUTH_CAPABILITY],
) => {
	const agent = asAgent(t, await addAgent(t));
	await agent.mutation(api.agent.hello, { version: "9.9.9", capabilities });
	return agent;
};

const claimDesired = async (agent: Awaited<ReturnType<typeof helloAgent>>) => {
	const next = await agent.mutation(api.agent.claimNext, {});
	if (!next) throw new Error("expected a claim");
	const lease = { jobId: next.jobId, leaseId: next.leaseId };
	const desired = await agent.query(api.infra.agent.getTraefikDesired, lease);
	await agent.mutation(api.agent.complete, {
		...lease,
		result: { kind: "none" },
	});
	return { spec: next.spec, desired };
};

const access = (
	t: TestConvex,
	userId: string,
	serverId?: Id<"servers">,
): Promise<{ port: number; user: string; password: string } | null> =>
	asUser(t, userId).query(api.infra.webServer.getDashboardAccess, {
		serverId,
	});

const passwordOf = async (
	t: TestConvex,
	userId: string,
	serverId?: Id<"servers">,
) => {
	const found = await access(t, userId, serverId);
	if (!found) throw new Error("expected a password");
	return found.password;
};

// Every row of every table but `secrets`, which holds ciphertext only.
const everythingButSecrets = (t: TestConvex) =>
	t.run(async (ctx) => {
		const rows: unknown[] = [];
		for (const table of Object.keys(schema.tables)) {
			if (table === "secrets") continue;
			rows.push(...(await ctx.db.query(table as "jobs").collect()));
		}
		return JSON.stringify(rows);
	});

const storedSecrets = (t: TestConvex) =>
	t.run(async (ctx) => JSON.stringify(await ctx.db.query("secrets").collect()));

const hashOf = (users: string[]) => {
	expect(users).toHaveLength(1);
	const [user, hash] = (users[0] ?? "").split(/:(.*)/s);
	expect(user).toBe("admin");
	return hash ?? "";
};

describe("the Traefik dashboard's password", () => {
	test("switching the dashboard on makes a password; the agent gets only its bcrypt hash", async () => {
		const t = await setupInstance();
		const agent = await helloAgent(t);
		expect(await access(t, "alice")).toBeNull();

		await asUser(t, "alice").action(api.infra.webServer.setDashboard, {
			enabled: true,
		});
		const shown = await access(t, "alice");
		expect(shown).toMatchObject({ port: 8080, user: "admin" });
		const password = shown?.password ?? "";
		expect(password).toMatch(/^[A-Za-z0-9_-]{32}$/);

		const { spec, desired } = await claimDesired(agent);
		expect(spec.kind).toBe("infra.traefikApply");
		expect(desired.dashboardEnabled).toBe(true);
		const hash = hashOf(desired.dashboardUsers);
		expect(hash).toMatch(/^\$2[aby]\$10\$/);
		expect(bcrypt.compareSync(password, hash)).toBe(true);
		expect(JSON.stringify(desired)).not.toContain(password);

		const secrets = await storedSecrets(t);
		expect(secrets).not.toContain(password);
		expect(secrets).not.toContain(hash);
	});

	test("neither the password nor its hash is in a job, a log or an audit entry", async () => {
		const t = await setupInstance();
		const agent = await helloAgent(t);
		const alice = asUser(t, "alice");
		await alice.action(api.infra.webServer.setDashboard, { enabled: true });
		const first = await passwordOf(t, "alice");
		const firstHash = hashOf(
			(await claimDesired(agent)).desired.dashboardUsers,
		);
		await alice.action(api.infra.webServer.regenerateDashboardPassword, {});
		const second = await passwordOf(t, "alice");
		const secondHash = hashOf(
			(await claimDesired(agent)).desired.dashboardUsers,
		);

		const rows = await everythingButSecrets(t);
		for (const secret of [first, firstHash, second, secondHash]) {
			expect(rows).not.toContain(secret);
		}
		const audits = await t.run((ctx) => ctx.db.query("auditEvents").collect());
		expect(
			audits
				.filter((row) => row.action === "traefik.update")
				.map((row) => row.details),
		).toEqual([{ what: "dashboard" }, { what: "dashboard password" }]);
	});

	test("only who may switch the dashboard reads its password", async () => {
		const t = await setupInstance();
		const serverId = await addServer(t, "org2");
		await asUser(t, "alice").action(api.infra.webServer.setDashboard, {
			enabled: true,
		});
		await asUser(t, "eve").action(api.infra.webServer.setDashboard, {
			serverId,
			enabled: true,
		});

		expect((await access(t, "alice"))?.password).toMatch(/^.{32}$/);
		expect((await access(t, "bob"))?.password).toBe(
			await passwordOf(t, "alice"),
		);
		for (const stranger of ["mallory", "eve", "erin", "nobody"]) {
			await expect(access(t, stranger)).rejects.toThrow(
				/instance administrator/,
			);
		}
		await expect(
			t.query(api.infra.webServer.getDashboardAccess, {}),
		).rejects.toThrow();

		expect((await access(t, "eve", serverId))?.password).toMatch(/^.{32}$/);
		for (const stranger of ["erin", "alice", "mallory", "nobody"]) {
			await expect(access(t, stranger, serverId)).rejects.toThrow();
		}
		await expect(
			t.query(api.infra.webServer.getDashboardAccess, { serverId }),
		).rejects.toThrow();
		expect(await passwordOf(t, "eve", serverId)).not.toBe(
			await passwordOf(t, "alice"),
		);

		for (const stranger of ["mallory", "eve"]) {
			await expect(
				asUser(t, stranger).action(
					api.infra.webServer.regenerateDashboardPassword,
					{},
				),
			).rejects.toThrow(/instance administrator/);
			await expect(
				asUser(t, stranger).action(api.infra.webServer.setDashboard, {
					enabled: false,
				}),
			).rejects.toThrow(/instance administrator/);
		}
		await expect(
			asUser(t, "erin").action(
				api.infra.webServer.regenerateDashboardPassword,
				{ serverId },
			),
		).rejects.toThrow();
	});

	test("a new password replaces the old one and Traefik is configured again", async () => {
		const t = await setupInstance();
		const agent = await helloAgent(t);
		const alice = asUser(t, "alice");
		await expect(
			alice.action(api.infra.webServer.regenerateDashboardPassword, {}),
		).rejects.toThrow(/dashboard is off/);

		await alice.action(api.infra.webServer.setDashboard, { enabled: true });
		const before = await passwordOf(t, "alice");
		const beforeHash = hashOf(
			(await claimDesired(agent)).desired.dashboardUsers,
		);

		const jobId = await alice.action(
			api.infra.webServer.regenerateDashboardPassword,
			{},
		);
		expect(await t.run((ctx) => ctx.db.get("jobs", jobId))).toMatchObject({
			status: "queued",
			group: "traefik:local",
			spec: { kind: "infra.traefikApply" },
		});
		const after = await passwordOf(t, "alice");
		expect(after).not.toBe(before);
		const afterHash = hashOf(
			(await claimDesired(agent)).desired.dashboardUsers,
		);
		expect(afterHash).not.toBe(beforeHash);
		expect(bcrypt.compareSync(after, afterHash)).toBe(true);
		expect(bcrypt.compareSync(before, afterHash)).toBe(false);
	});

	test("switching the dashboard off hides the password; on again, it is the same one", async () => {
		const t = await setupInstance();
		const agent = await helloAgent(t);
		const alice = asUser(t, "alice");
		await alice.action(api.infra.webServer.setDashboard, { enabled: true });
		const password = await passwordOf(t, "alice");
		await claimDesired(agent);

		await alice.action(api.infra.webServer.setDashboard, { enabled: false });
		expect(await access(t, "alice")).toBeNull();
		expect((await claimDesired(agent)).desired).toMatchObject({
			dashboardEnabled: false,
			dashboardUsers: [],
		});

		await alice.action(api.infra.webServer.setDashboard, { enabled: true });
		expect(await passwordOf(t, "alice")).toBe(password);
	});

	test("an agent that can't put the dashboard behind its password is told it is off", async () => {
		const t = await setupInstance();
		const old = await helloAgent(t, ["infra.traefikApply"]);
		await asUser(t, "alice").action(api.infra.webServer.setDashboard, {
			enabled: true,
		});
		expect((await claimDesired(old)).desired).toMatchObject({
			dashboardEnabled: false,
			dashboardUsers: [],
		});
	});

	test("removing a server removes its dashboard password", async () => {
		const t = await setupInstance();
		const serverId = await addServer(t, "org1");
		await asUser(t, "alice").action(api.infra.webServer.setDashboard, {
			serverId,
			enabled: true,
		});
		expect(JSON.parse(await storedSecrets(t))).toHaveLength(2);
		vi.useFakeTimers();
		await asUser(t, "alice").mutation(api.servers.remove, { serverId });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(JSON.parse(await storedSecrets(t))).toEqual([]);
	});
});

describe("a dashboard switched on before it had a password", () => {
	const legacy = (t: TestConvex, serverId?: Id<"servers">) =>
		t.run((ctx) =>
			ctx.db.insert("traefikSettings", {
				organizationId: "org1",
				serverId,
				additionalPorts: [],
				dashboardEnabled: true,
				envManaged: false,
			}),
		);

	const traefikJobs = (t: TestConvex) =>
		t.run(async (ctx) =>
			(await ctx.db.query("jobs").collect()).filter(
				(job) => job.spec.kind === "infra.traefikApply",
			),
		);

	test("gets one, and its Traefik is configured again, when the upgraded agent comes online", async () => {
		const t = await setupInstance();
		const serverId = await addServer(t, "org1");
		const offServerId = await addServer(t, "org2");
		await legacy(t);
		await legacy(t, serverId);
		await t.run((ctx) =>
			ctx.db.insert("traefikSettings", {
				organizationId: "org2",
				serverId: offServerId,
				additionalPorts: [],
				dashboardEnabled: false,
				envManaged: false,
			}),
		);
		expect(await access(t, "alice")).toBeNull();

		vi.useFakeTimers();
		const agent = await helloAgent(t);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		vi.useRealTimers();

		const local = await passwordOf(t, "alice");
		const remote = await passwordOf(t, "alice", serverId);
		expect(local).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(remote).not.toBe(local);
		expect(await access(t, "eve", offServerId)).toBeNull();
		expect(
			(await traefikJobs(t)).map((job) => [job.partition, job.status]).sort(),
		).toEqual(
			[
				["local", "queued"],
				[serverId, "queued"],
			].sort(),
		);
		const first = await claimDesired(agent);
		expect(first.desired.dashboardEnabled).toBe(true);
		expect(
			[local, remote].some((password) =>
				bcrypt.compareSync(password, hashOf(first.desired.dashboardUsers)),
			),
		).toBe(true);

		const audits = await t.run((ctx) => ctx.db.query("auditEvents").collect());
		expect(
			audits.map((row) => [row.action, row.actorType, row.details]),
		).toEqual([
			["traefik.update", "system", { what: "dashboard password" }],
			["traefik.update", "system", { what: "dashboard password" }],
		]);
		const rows = await everythingButSecrets(t);
		expect(rows).not.toContain(local);
		expect(rows).not.toContain(remote);

		vi.useFakeTimers();
		await helloAgent(t);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		vi.useRealTimers();
		expect(await traefikJobs(t)).toHaveLength(2);
		expect(await passwordOf(t, "alice")).toBe(local);
	});

	test("on a server that could not be reached then, is given its password when a job next reads that server", async () => {
		const t = await setupInstance();
		const serverId = await addServer(t, "org1");
		await legacy(t, serverId);
		vi.useFakeTimers();
		const agent = await helloAgent(t);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		vi.useRealTimers();
		const password = await passwordOf(t, "alice", serverId);

		// The server does not answer: the apply fails for good.
		const failed = await agent.mutation(api.agent.claimNext, {});
		expect(failed?.spec).toMatchObject({ kind: "infra.traefikApply" });
		await agent.mutation(api.agent.fail, {
			jobId: failed?.jobId as Id<"jobs">,
			leaseId: failed?.leaseId as string,
			error: "connect ETIMEDOUT",
		});
		expect((await traefikJobs(t)).map((job) => job.status)).toEqual(["failed"]);

		const read = async (state: object) => {
			await asUser(t, "alice").mutation(api.infra.snapshots.refresh, {
				serverId,
				kind: "health",
			});
			const next = await agent.mutation(api.agent.claimNext, {});
			expect(next?.spec).toMatchObject({ kind: "infra.inspect" });
			const lease = {
				jobId: next?.jobId as Id<"jobs">,
				leaseId: next?.leaseId as string,
			};
			for (const _report of ["first", "again"]) {
				await agent.mutation(api.infra.agent.reportSnapshot, {
					...lease,
					kind: "traefik",
					data: JSON.stringify(state),
				});
			}
			await agent.mutation(api.agent.complete, {
				...lease,
				result: { kind: "none" },
			});
		};
		const queued = async () =>
			(await traefikJobs(t)).filter((job) => job.status === "queued");

		await read({ exists: true, dashboard: true, insecureApi: false });
		await read({ exists: true, dashboard: true });
		expect(await queued()).toEqual([]);

		await read({ exists: true, dashboard: true, insecureApi: true });
		expect(await queued()).toMatchObject([
			{
				organizationId: "org1",
				partition: serverId,
				group: `traefik:${serverId}`,
				spec: { kind: "infra.traefikApply", serverId },
				maxAttempts: 3,
				idempotent: true,
			},
		]);
		const applied = await claimDesired(agent);
		expect(applied.spec).toMatchObject({ kind: "infra.traefikApply" });
		expect(applied.desired.dashboardEnabled).toBe(true);
		expect(
			bcrypt.compareSync(password, hashOf(applied.desired.dashboardUsers)),
		).toBe(true);
		expect(await queued()).toEqual([]);
	});

	test("is left alone by an agent that could only serve it without a password", async () => {
		const t = await setupInstance();
		await legacy(t);
		vi.useFakeTimers();
		await helloAgent(t, ["infra.traefikApply"]);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		vi.useRealTimers();
		expect(await traefikJobs(t)).toEqual([]);
		expect(await access(t, "alice")).toBeNull();
	});

	test("is switched off instead when a password can't be made", async () => {
		const t = await setupInstance();
		const settingsId = await legacy(t);
		const key = process.env.SECRETS_KEY;
		delete process.env.SECRETS_KEY;
		try {
			vi.useFakeTimers();
			const agent = await helloAgent(t);
			await t.finishAllScheduledFunctions(vi.runAllTimers);
			vi.useRealTimers();
			expect(
				await t.run((ctx) => ctx.db.get("traefikSettings", settingsId)),
			).toMatchObject({ dashboardEnabled: false });
			expect((await claimDesired(agent)).desired).toMatchObject({
				dashboardEnabled: false,
				dashboardUsers: [],
			});
		} finally {
			process.env.SECRETS_KEY = key;
		}
	});
});
