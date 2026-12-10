import { afterEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import crons from "./crons";
import {
	addAgent,
	addMember,
	asAgent,
	asApiKey,
	asUser,
	setup,
	type TestConvex,
} from "./test.setup";
import { START_CHECK_RECENT_MS } from "./updates";

const DAY = 24 * 60 * 60 * 1000;

// A Better Auth account: the "Updated to" notice reads its creation time.
const addAccount = async (t: TestConvex, email: string, createdAt: number) => {
	const { _id } = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "user",
			data: {
				name: email.split("@")[0],
				email,
				emailVerified: true,
				createdAt,
				updatedAt: createdAt,
			},
		} as never,
	})) as { _id: string };
	return _id;
};

const setupInstance = async () => {
	const t = setup();
	const before = Date.now() - DAY;
	const alice = await addAccount(t, "alice@example.test", before);
	const mallory = await addAccount(t, "mallory@example.test", before);
	const eve = await addAccount(t, "eve@example.test", before);
	await addMember(t, "org1", alice, "owner");
	await addMember(t, "org1", mallory, "member");
	await addMember(t, "org2", eve, "owner");
	return { t, alice, mallory, eve };
};

const claim = async (t: TestConvex, agentId?: Id<"agents">) => {
	const agent = asAgent(t, agentId ?? (await addAgent(t)));
	const next = await agent.mutation(api.agent.claimNext, {});
	if (!next) throw new Error("expected a claim");
	return { agent, jobId: next.jobId, leaseId: next.leaseId };
};

const finish = async (
	job: Awaited<ReturnType<typeof claim>>,
	outcome: "succeeded" | "failed",
) => {
	if (outcome === "succeeded") {
		await job.agent.mutation(api.agent.complete, {
			jobId: job.jobId,
			leaseId: job.leaseId,
			result: { kind: "none" },
		});
	} else {
		await job.agent.mutation(api.agent.fail, {
			jobId: job.jobId,
			leaseId: job.leaseId,
			error: "pull failed",
		});
	}
};

const hello = (t: TestConvex, agentId: Id<"agents">, version: string) =>
	asAgent(t, agentId).mutation(api.agent.hello, {
		version,
		capabilities: [],
	});

const instance = (t: TestConvex) =>
	t.run((ctx) =>
		ctx.db
			.query("panelUpdates")
			.withIndex("by_key", (q) => q.eq("key", "instance"))
			.unique(),
	);

const NOTES = `## 0.1.11 - 2026-12-03

### Added

- What's new, in the panel.
`;

afterEach(() => {
	vi.useRealTimers();
});

describe("update checks", () => {
	test("automatic checks are on, and only an instance administrator changes that", async () => {
		const { t, alice, mallory, eve } = await setupInstance();
		const admin = asUser(t, alice);
		expect((await admin.query(api.updates.view, {})).update?.autoCheck).toBe(
			true,
		);
		expect((await admin.query(api.updates.view, {})).showNotice).toBe(false);
		await expect(
			asUser(t, mallory).mutation(api.updates.setAutoCheck, {
				enabled: false,
			}),
		).rejects.toThrow(/instance administrator/);
		await expect(
			asUser(t, eve).mutation(api.updates.setAutoCheck, { enabled: false }),
		).rejects.toThrow(/instance administrator/);
		await expect(
			asApiKey(t, alice, "org1").query(api.updates.view, {}),
		).rejects.toThrow(/API key/);

		await admin.mutation(api.updates.setAutoCheck, { enabled: false });
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
		await admin.mutation(api.updates.setAutoCheck, { enabled: true });
		const jobId = await t.mutation(internal.updates.enqueueAutomatic, {});
		expect(jobId).toBeTruthy();
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
		const agent = asAgent(t, await addAgent(t));
		expect(await agent.mutation(api.updates.ensureCheck, {})).toBeNull();
	});

	test("an API key of the root organization cannot change automatic checks", async () => {
		const { t, alice } = await setupInstance();
		await expect(
			asApiKey(t, alice, "org1").mutation(api.updates.setAutoCheck, {
				enabled: false,
			}),
		).rejects.toThrow(/API key/);
		expect(
			(await asUser(t, alice).query(api.updates.view, {})).update?.autoCheck,
		).toBe(true);
	});

	test("the six-hour check is registered as a cron", () => {
		const registered = (
			crons as unknown as {
				crons: Record<
					string,
					{ name: string; schedule: Record<string, unknown> }
				>;
			}
		).crons["infra: check for panel updates"];
		expect(registered?.name).toBe("updates:enqueueAutomatic");
		expect(registered?.schedule).toEqual({ type: "interval", hours: 6 });
	});

	test("a check with no root organization does nothing", async () => {
		const t = setup();
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
	});

	test("an automatic check is not queued while one is queued or running", async () => {
		const { t } = await setupInstance();
		expect(
			await t.mutation(internal.updates.enqueueAutomatic, {}),
		).toBeTruthy();
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
		const running = await claim(t);
		const job = await t.run((ctx) => ctx.db.get("jobs", running.jobId));
		expect(job?.status).toBe("running");
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
		await finish(running, "succeeded");
		expect(
			await t.mutation(internal.updates.enqueueAutomatic, {}),
		).toBeTruthy();
	});

	test("a running check queued before its id was recorded still counts", async () => {
		const { t } = await setupInstance();
		await t.run((ctx) =>
			ctx.db.insert("jobs", {
				organizationId: "org1",
				partition: "local",
				group: "panel:local",
				spec: { kind: "infra.panelAction", action: { type: "checkUpdate" } },
				status: "running",
				attempts: 1,
				maxAttempts: 1,
				idempotent: true,
				usesBuildSlot: false,
				cancelRequested: false,
			}),
		);
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
	});

	test("the check on agent start is skipped within an hour of the last one", async () => {
		const { t } = await setupInstance();
		vi.useFakeTimers({ toFake: ["Date"] });
		const agentId = await addAgent(t);
		const agent = asAgent(t, agentId);
		expect(await agent.mutation(api.updates.ensureCheck, {})).toBeTruthy();
		const check = await claim(t, agentId);
		await agent.mutation(api.updates.record, {
			jobId: check.jobId,
			leaseId: check.leaseId,
			currentVersion: "0.1.10",
			latestVersion: "0.1.10",
			updateAvailable: false,
		});
		await finish(check, "succeeded");
		// A crash loop: the agent starts again and again.
		vi.setSystemTime(Date.now() + 5 * 60 * 1000);
		expect(await agent.mutation(api.updates.ensureCheck, {})).toBeNull();
		vi.setSystemTime(Date.now() + START_CHECK_RECENT_MS);
		expect(await agent.mutation(api.updates.ensureCheck, {})).toBeTruthy();
		// The six-hour cron does not wait for the hour.
		const second = await claim(t, agentId);
		await finish(second, "failed");
		expect(
			await t.mutation(internal.updates.enqueueAutomatic, {}),
		).toBeTruthy();
	});

	test("a manual check is refused while one runs and for half a minute after", async () => {
		const { t, alice } = await setupInstance();
		const admin = asUser(t, alice);
		const check = () =>
			admin.mutation(api.infra.panel.runAction, {
				action: { type: "checkUpdate" },
			});
		await admin.mutation(api.updates.setAutoCheck, { enabled: false });
		const first = await check();
		expect(first).toBeTruthy();
		await expect(check()).rejects.toThrow(/already running/);
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
		const running = await claim(t);
		expect(running.jobId).toBe(first);
		expect((await admin.query(api.updates.view, {})).update?.checking).toBe(
			true,
		);
		await expect(check()).rejects.toThrow(/already running/);
		await running.agent.mutation(api.updates.record, {
			jobId: running.jobId,
			leaseId: running.leaseId,
			error: "registry answered 500",
		});
		await finish(running, "failed");
		expect((await admin.query(api.updates.view, {})).update?.checking).toBe(
			false,
		);
		await expect(check()).rejects.toThrow(/a moment ago/);
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 31_000);
		expect(await check()).toBeTruthy();
	});

	test("the check stores notes for admins, and a failure keeps the last version", async () => {
		const { t, alice, mallory, eve } = await setupInstance();
		const admin = asUser(t, alice);
		await t.mutation(internal.updates.enqueueAutomatic, {});
		const { agent, jobId, leaseId } = await claim(t);
		await agent.mutation(api.agent.hello, {
			version: "v0.1.10",
			capabilities: [],
		});
		await agent.mutation(api.updates.record, {
			jobId,
			leaseId,
			currentVersion: "0.1.10",
			releaseTag: "latest",
			latestVersion: "0.1.11",
			updateAvailable: true,
			releaseNotes: `${NOTES}\n<script>alert(1)</script>\n`,
		});
		const seen = await admin.query(api.updates.view, {});
		expect(seen.version).toBe("0.1.10");
		expect(seen.update).toMatchObject({
			latestVersion: "0.1.11",
			updateAvailable: true,
			error: null,
		});
		expect(seen.update?.releaseNotes).toContain("## 0.1.11");
		expect(seen.update?.releaseNotes).toContain("What's new");

		expect(
			(await asUser(t, mallory).query(api.updates.view, {})).update,
		).toBeNull();
		expect(
			(await asUser(t, eve).query(api.updates.view, {})).update,
		).toBeNull();

		await agent.mutation(api.updates.record, {
			jobId,
			leaseId,
			error: "registry answered 500",
		});
		const after = await admin.query(api.updates.view, {});
		expect(after.update?.latestVersion).toBe("0.1.11");
		expect(after.update?.releaseNotes).toContain("What's new");
		expect(after.update?.error).toBe("registry answered 500");

		// The next good check clears the error and keeps the other fields.
		await agent.mutation(api.updates.record, {
			jobId,
			leaseId,
			currentVersion: "0.1.10",
			releaseTag: "latest",
			latestVersion: "0.1.10",
			updateAvailable: false,
		});
		const row = await instance(t);
		expect(row?.error).toBeUndefined();
		expect(row?.releaseNotes).toBeUndefined();
		expect(row?.lastCheckJobId).toBe(jobId);
		expect(row?.runningVersion).toBe("0.1.10");
	});

	test("notes that are not a changelog are not stored", async () => {
		const { t, alice } = await setupInstance();
		await t.mutation(internal.updates.enqueueAutomatic, {});
		const { agent, jobId, leaseId } = await claim(t);
		await agent.mutation(api.updates.record, {
			jobId,
			leaseId,
			currentVersion: "0.1.10",
			releaseTag: "latest",
			latestVersion: "0.1.11",
			updateAvailable: true,
			releaseNotes: "<script>alert(1)</script><iframe src='x'></iframe>",
		});
		const seen = await asUser(t, alice).query(api.updates.view, {});
		expect(seen.update?.releaseNotes).toBeNull();
		expect(seen.update?.updateAvailable).toBe(true);
	});

	test("recording needs the check job's lease", async () => {
		const { t, alice } = await setupInstance();
		const admin = asUser(t, alice);
		const reload = await admin.mutation(api.infra.panel.runAction, {
			action: { type: "reload" },
		});
		const { agent, jobId, leaseId } = await claim(t);
		expect(jobId).toBe(reload);
		await expect(
			agent.mutation(api.updates.record, {
				jobId,
				leaseId,
				currentVersion: "0.1.10",
				latestVersion: "0.1.11",
				updateAvailable: true,
			}),
		).rejects.toThrow(/Not an update check/);
		await expect(
			agent.mutation(api.updates.record, {
				jobId,
				leaseId: "nope",
				error: "no",
			}),
		).rejects.toThrow(/Lease lost/);
		await expect(
			admin.mutation(api.updates.record, {
				jobId: jobId as Id<"jobs">,
				leaseId,
				error: "no",
			}),
		).rejects.toThrow(/Agent authentication/);
	});
});

describe("the last update", () => {
	test("a successful retry stays the last update however many checks follow", async () => {
		const { t, alice } = await setupInstance();
		const admin = asUser(t, alice);
		const update = () =>
			admin.mutation(api.infra.panel.runAction, {
				action: { type: "update" },
			});
		const failed = await update();
		await finish(await claim(t), "failed");
		expect((await admin.query(api.infra.panel.lastUpdate, {}))?.jobId).toBe(
			failed,
		);
		const retried = await update();
		await finish(await claim(t), "succeeded");
		// Automatic checks share the update's job group and kind.
		await t.run(async (ctx) => {
			for (let i = 0; i < 60; i++) {
				await ctx.db.insert("jobs", {
					organizationId: "org1",
					partition: "local",
					group: "panel:local",
					spec: {
						kind: "infra.panelAction",
						action: { type: "checkUpdate" },
					},
					status: "succeeded",
					attempts: 1,
					maxAttempts: 1,
					idempotent: true,
					usesBuildSlot: false,
					cancelRequested: false,
					finishedAt: Date.now(),
				});
			}
		});
		expect(await admin.query(api.infra.panel.lastUpdate, {})).toMatchObject({
			jobId: retried,
			status: "succeeded",
			error: null,
		});
		expect(
			await asUser(t, await addAccount(t, "x@example.test", 0)).query(
				api.infra.panel.lastUpdate,
				{},
			),
		).toBeNull();
	});

	test("an update queued by an older release is still found", async () => {
		const { t, alice } = await setupInstance();
		const jobId = await t.run((ctx) =>
			ctx.db.insert("jobs", {
				organizationId: "org1",
				partition: "local",
				group: "panel:local",
				spec: { kind: "infra.panelAction", action: { type: "update" } },
				status: "failed",
				error: "pull failed",
				attempts: 1,
				maxAttempts: 1,
				idempotent: false,
				usesBuildSlot: false,
				cancelRequested: false,
			}),
		);
		expect(
			await asUser(t, alice).query(api.infra.panel.lastUpdate, {}),
		).toMatchObject({ jobId, status: "failed", error: "pull failed" });
	});
});

describe("the Updated to notice", () => {
	test("a fresh install shows no notice, and repeated starts write nothing", async () => {
		const t = setup();
		const agentId = await addAgent(t);
		await hello(t, agentId, "0.1.11");
		const changedAt = (await instance(t))?.versionChangedAt ?? 0;
		// The first administrator signs up after the panel first started.
		const owner = await addAccount(t, "owner@example.test", changedAt + 1);
		await addMember(t, "org1", owner, "owner");
		await hello(t, agentId, "0.1.11");
		expect(
			(await asUser(t, owner).query(api.updates.view, {})).showNotice,
		).toBe(false);
		const row = await instance(t);
		expect(row?.runningVersion).toBe("0.1.11");
		expect(row?.versionChangedAt).toBe(changedAt);
	});

	test("the first start after an update from a release that kept no version shows the notice", async () => {
		const { t, alice, mallory } = await setupInstance();
		const agentId = await addAgent(t);
		await hello(t, agentId, "0.1.11");
		expect(await instance(t)).toMatchObject({
			runningVersion: "0.1.11",
			previousVersion: "unknown",
		});
		expect(await asUser(t, alice).query(api.updates.view, {})).toMatchObject({
			version: "0.1.11",
			showNotice: true,
		});
		expect(
			(await asUser(t, mallory).query(api.updates.view, {})).showNotice,
		).toBe(true);
		await asUser(t, alice).mutation(api.updates.dismissNotice, {});
		await hello(t, agentId, "0.1.11");
		expect(
			(await asUser(t, alice).query(api.updates.view, {})).showNotice,
		).toBe(false);
	});

	test("an update shows it to existing users until each dismisses it, and the next update shows it again", async () => {
		const { t, alice, mallory } = await setupInstance();
		const agentId = await addAgent(t);
		await hello(t, agentId, "0.1.10");
		await hello(t, agentId, "v0.1.11");
		const row = await instance(t);
		expect(row).toMatchObject({
			runningVersion: "0.1.11",
			previousVersion: "0.1.10",
		});
		const changedAt = row?.versionChangedAt ?? 0;
		expect(changedAt).toBeGreaterThan(0);

		const view = async (userId: string) =>
			await asUser(t, userId).query(api.updates.view, {});
		expect(await view(alice)).toMatchObject({
			version: "0.1.11",
			showNotice: true,
		});
		expect((await view(mallory)).showNotice).toBe(true);
		// Invited after the update: never saw the old version.
		const newcomer = await addAccount(t, "new@example.test", changedAt + 1);
		await addMember(t, "org1", newcomer, "member");
		expect((await view(newcomer)).showNotice).toBe(false);

		await asUser(t, alice).mutation(api.updates.dismissNotice, {});
		expect((await view(alice)).showNotice).toBe(false);
		expect((await view(mallory)).showNotice).toBe(true);
		// A restart on the same version changes nothing.
		await hello(t, agentId, "0.1.11");
		expect((await view(alice)).showNotice).toBe(false);
		expect((await instance(t))?.versionChangedAt).toBe(changedAt);

		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + DAY);
		await hello(t, agentId, "0.1.12");
		expect(await view(alice)).toMatchObject({
			version: "0.1.12",
			showNotice: true,
		});
		// Joined between the two updates: this one is news to them.
		expect((await view(newcomer)).showNotice).toBe(true);
	});

	test("a rollback to an older release shows no notice", async () => {
		const { t, alice } = await setupInstance();
		const agentId = await addAgent(t);
		await hello(t, agentId, "0.1.12");
		await hello(t, agentId, "0.1.11");
		expect(
			(await asUser(t, alice).query(api.updates.view, {})).showNotice,
		).toBe(false);
	});

	test("an installed release stops being offered even with checks off", async () => {
		const { t, alice } = await setupInstance();
		const admin = asUser(t, alice);
		const agentId = await addAgent(t);
		await t.mutation(internal.updates.enqueueAutomatic, {});
		const { agent, jobId, leaseId } = await claim(t, agentId);
		await hello(t, agentId, "0.1.10");
		await agent.mutation(api.updates.record, {
			jobId,
			leaseId,
			currentVersion: "0.1.10",
			latestVersion: "0.1.11",
			updateAvailable: true,
			releaseNotes: NOTES,
		});
		await admin.mutation(api.updates.setAutoCheck, { enabled: false });
		await hello(t, agentId, "0.1.11");
		const upgraded = await admin.query(api.updates.view, {});
		expect(upgraded.version).toBe("0.1.11");
		expect(upgraded.update?.autoCheck).toBe(false);
		expect(upgraded.update?.updateAvailable).toBe(false);
		const row = await instance(t);
		expect(row?.updateAvailable).toBe(false);
		expect(row?.releaseNotes).toBeUndefined();
	});

	test("on a moving channel a new running version ends the offer", async () => {
		const { t, alice } = await setupInstance();
		const agentId = await addAgent(t);
		await t.mutation(internal.updates.enqueueAutomatic, {});
		const { agent, jobId, leaseId } = await claim(t, agentId);
		await hello(t, agentId, "0.1.11-canary.aaaaaaa");
		await agent.mutation(api.updates.record, {
			jobId,
			leaseId,
			currentVersion: "0.1.11-canary.aaaaaaa",
			releaseTag: "canary",
			latestVersion: "canary",
			updateAvailable: true,
		});
		const view = () => asUser(t, alice).query(api.updates.view, {});
		expect((await view()).update?.updateAvailable).toBe(true);
		await hello(t, agentId, "0.1.11-canary.bbbbbbb");
		expect((await view()).update?.updateAvailable).toBe(false);
	});
});
