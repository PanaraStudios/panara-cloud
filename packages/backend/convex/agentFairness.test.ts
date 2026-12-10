import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
	JOB_DEADLINE_MS,
	JOB_STOP_GRACE_MS,
	LOG_LIMIT_NOTE,
	MAX_JOB_LOG_CHARS,
	OVERDUE_ERROR,
} from "./agent";
import { enqueueJob, MAX_QUEUED_BUILDS_PER_ORG } from "./lib/jobs";
import {
	addAgent,
	addMember,
	asAgent,
	setup,
	type TestConvex,
} from "./test.setup";

// org1 is the root organization; org2 and org3 are tenants.
const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "alice", "owner");
	await addMember(t, "org2", "mallory", "owner");
	await addMember(t, "org3", "eve", "owner");
	return { t, agent: asAgent(t, await addAgent(t)) };
};

const insertJob = (
	t: TestConvex,
	organizationId: string,
	group: string,
	fields: { status?: "queued" | "running"; startedAt?: number } = {},
) =>
	t.run((ctx) =>
		ctx.db.insert("jobs", {
			organizationId,
			partition: `srv-${organizationId}`,
			group,
			spec: { kind: "noop", message: group },
			status: fields.status ?? "queued",
			startedAt: fields.startedAt,
			attempts: 0,
			maxAttempts: 1,
			idempotent: false,
			usesBuildSlot: false,
			cancelRequested: false,
		}),
	);

describe("the shared job queue", () => {
	test("waiting jobs of one organization don't hide others' behind them", async () => {
		const { t, agent } = await seed();
		await insertJob(t, "org2", "application:a", { status: "running" });
		for (let i = 0; i < 150; i++) await insertJob(t, "org2", "application:a");
		const other = await insertJob(t, "org3", "application:b");
		const claim = await agent.mutation(api.agent.claimNext, {});
		expect(claim?.jobId).toBe(other);
	});

	test("a thousand waiting jobs of one organization don't hide others' behind them", async () => {
		const { t, agent } = await seed();
		const head = await insertJob(t, "org2", "application:a");
		await t.run(async (ctx) => {
			for (let i = 0; i < 1200; i++) {
				await ctx.db.insert("jobs", {
					organizationId: "org2",
					partition: "srv-org2",
					group: "application:a",
					spec: { kind: "noop", message: "flood" },
					status: "queued",
					attempts: 0,
					maxAttempts: 1,
					idempotent: false,
					usesBuildSlot: false,
					cancelRequested: false,
				});
			}
		});
		const other = await insertJob(t, "org3", "application:b");
		const root = await insertJob(t, "org1", "application:r");
		const quick = await t.run((ctx) =>
			ctx.db.insert("jobs", {
				organizationId: "org3",
				partition: "srv-org3",
				group: "inspect:srv-org3",
				spec: { kind: "infra.inspect", what: "containers" },
				status: "queued",
				attempts: 0,
				maxAttempts: 1,
				idempotent: true,
				usesBuildSlot: false,
				cancelRequested: false,
			}),
		);
		expect((await agent.mutation(api.agent.claimNext, {}))?.jobId).toBe(head);
		expect(await agent.query(api.agent.claimable, {})).toEqual({
			next: other,
			nextQuick: quick,
		});
		expect((await agent.mutation(api.agent.claimNext, {}))?.jobId).toBe(other);
		expect((await agent.mutation(api.agent.claimNext, {}))?.jobId).toBe(root);
		expect(
			(await agent.mutation(api.agent.claimNext, { quickOnly: true }))?.jobId,
		).toBe(quick);
		expect(await agent.mutation(api.agent.claimNext, {})).toBeNull();
	});

	test("an organization runs at most its share of the agent's slots", async () => {
		const { t, agent } = await seed();
		await insertJob(t, "org2", "application:a", { status: "running" });
		await insertJob(t, "org2", "application:b", { status: "running" });
		await insertJob(t, "org2", "application:c");
		const other = await insertJob(t, "org3", "application:d");
		expect((await agent.mutation(api.agent.claimNext, {}))?.jobId).toBe(other);
		expect(await agent.mutation(api.agent.claimNext, {})).toBeNull();
		// The root organization isn't capped.
		await insertJob(t, "org1", "application:r1", { status: "running" });
		await insertJob(t, "org1", "application:r2", { status: "running" });
		const root = await insertJob(t, "org1", "application:r3");
		expect((await agent.mutation(api.agent.claimNext, {}))?.jobId).toBe(root);
	});

	test("tenant jobs past their deadline are cancelled on the next heartbeat", async () => {
		const { t, agent } = await seed();
		const tenant = await insertJob(t, "org2", "application:a");
		const claim = await agent.mutation(api.agent.claimNext, {});
		expect(claim?.jobId).toBe(tenant);
		const beat = () =>
			agent.mutation(api.agent.heartbeat, {
				jobId: claim?.jobId as Id<"jobs">,
				leaseId: claim?.leaseId as string,
			});
		expect((await beat()).cancelRequested).toBe(false);
		await t.run((ctx) =>
			ctx.db.patch("jobs", tenant, {
				startedAt: Date.now() - JOB_DEADLINE_MS - 1,
			}),
		);
		expect((await beat()).cancelRequested).toBe(true);
	});

	test("a tenant job that ignores its deadline cancel is ended and frees its slots", async () => {
		const { t, agent } = await seed();
		const stuck = await insertJob(t, "org2", "compose:a");
		const claim = await agent.mutation(api.agent.claimNext, {});
		const lease = {
			jobId: claim?.jobId as Id<"jobs">,
			leaseId: claim?.leaseId as string,
		};
		const startedAgo = (ms: number) =>
			t.run((ctx) =>
				ctx.db.patch("jobs", stuck, { startedAt: Date.now() - ms }),
			);
		await startedAgo(JOB_DEADLINE_MS + 1);
		expect(await agent.mutation(api.agent.heartbeat, lease)).toEqual({
			cancelRequested: true,
		});
		// Work handed to Docker has until the grace period ends to finish.
		await startedAgo(JOB_DEADLINE_MS + JOB_STOP_GRACE_MS - 60_000);
		await agent.mutation(api.agent.heartbeat, lease);
		expect(await t.run((ctx) => ctx.db.get("jobs", stuck))).toMatchObject({
			status: "running",
		});
		await insertJob(t, "org2", "compose:b", { status: "running" });
		const sameService = await insertJob(t, "org2", "compose:a");
		expect(await agent.mutation(api.agent.claimNext, {})).toBeNull();

		await startedAgo(JOB_DEADLINE_MS + JOB_STOP_GRACE_MS + 1);
		await agent.mutation(api.agent.heartbeat, lease);
		expect(await t.run((ctx) => ctx.db.get("jobs", stuck))).toMatchObject({
			status: "failed",
			error: OVERDUE_ERROR,
		});
		expect(
			await t.run((ctx) =>
				ctx.db
					.query("jobLeases")
					.withIndex("by_jobId", (q) => q.eq("jobId", stuck))
					.first(),
			),
		).toBeNull();
		await expect(agent.mutation(api.agent.heartbeat, lease)).rejects.toThrow(
			/Lease lost/,
		);
		expect((await agent.mutation(api.agent.claimNext, {}))?.jobId).toBe(
			sameService,
		);
	});

	test("the root organization's jobs are never ended for running long", async () => {
		const { t, agent } = await seed();
		const root = await insertJob(t, "org1", "compose:r");
		const claim = await agent.mutation(api.agent.claimNext, {});
		await t.run((ctx) =>
			ctx.db.patch("jobs", root, {
				startedAt: Date.now() - JOB_DEADLINE_MS - JOB_STOP_GRACE_MS - 1,
			}),
		);
		expect(
			await agent.mutation(api.agent.heartbeat, {
				jobId: claim?.jobId as Id<"jobs">,
				leaseId: claim?.leaseId as string,
			}),
		).toEqual({ cancelRequested: false });
		expect(await t.run((ctx) => ctx.db.get("jobs", root))).toMatchObject({
			status: "running",
		});
	});

	test("a tenant job's log is cut at the limit and the job carries on", async () => {
		const { t, agent } = await seed();
		const tenant = await insertJob(t, "org2", "application:a");
		const claim = await agent.mutation(api.agent.claimNext, {});
		const lease = {
			jobId: claim?.jobId as Id<"jobs">,
			leaseId: claim?.leaseId as string,
		};
		const text = "y".repeat(64 * 1024);
		let seq = 0;
		const append = () =>
			agent.mutation(api.agent.appendLogs, {
				...lease,
				chunks: Array.from({ length: 50 }, () => ({ seq: seq++, text })),
			});
		const calls = Math.floor(MAX_JOB_LOG_CHARS / (50 * text.length));
		for (let i = 0; i < calls; i++) {
			expect(await append()).toEqual({ full: false });
		}
		expect(await append()).toEqual({ full: true });
		// What an agent that doesn't read the answer sends next is dropped.
		expect(await append()).toEqual({ full: true });
		const stored = await t.run(async (ctx) => {
			let chars = 0;
			let last = "";
			for await (const chunk of ctx.db
				.query("jobLogChunks")
				.withIndex("by_jobId_and_seq", (q) => q.eq("jobId", tenant))) {
				if (chunk.text === text) chars += chunk.text.length;
				last = chunk.text;
			}
			return { chars, last };
		});
		expect(stored.chars).toBeLessThanOrEqual(MAX_JOB_LOG_CHARS);
		expect(stored.chars).toBeGreaterThan(MAX_JOB_LOG_CHARS - 50 * text.length);
		expect(stored.last).toBe(`\n${LOG_LIMIT_NOTE}\n`);
		expect(
			(await agent.mutation(api.agent.heartbeat, lease)).cancelRequested,
		).toBe(false);
		await agent.mutation(api.agent.complete, {
			...lease,
			result: { kind: "none" },
		});
		expect(await t.run((ctx) => ctx.db.get("jobs", tenant))).toMatchObject({
			status: "succeeded",
		});
	});

	test("the root organization's job logs have no limit", async () => {
		const { t, agent } = await seed();
		const root = await insertJob(t, "org1", "application:r");
		const claim = await agent.mutation(api.agent.claimNext, {});
		await t.run((ctx) =>
			ctx.db.insert("jobLogSizes", {
				jobId: root,
				chars: MAX_JOB_LOG_CHARS,
				full: false,
			}),
		);
		expect(
			await agent.mutation(api.agent.appendLogs, {
				jobId: claim?.jobId as Id<"jobs">,
				leaseId: claim?.leaseId as string,
				chunks: [{ seq: 0, text: "still building\n" }],
			}),
		).toEqual({ full: false });
		expect(
			await t.run((ctx) => ctx.db.query("jobLogChunks").collect()),
		).toMatchObject([{ jobId: root, seq: 0, text: "still building\n" }]);
	});

	test("an organization can't queue unbounded deployments", async () => {
		const { t } = await seed();
		const enqueue = (organizationId: string, i: number) =>
			t.run((ctx) =>
				enqueueJob(ctx, {
					organizationId,
					partition: `srv-${organizationId}`,
					group: `application:${i}`,
					spec: { kind: "noop", message: "x" },
					idempotent: false,
					usesBuildSlot: true,
				}),
			);
		for (let i = 0; i < MAX_QUEUED_BUILDS_PER_ORG; i++)
			await enqueue("org2", i);
		await expect(enqueue("org2", 999)).rejects.toThrow(/deployments waiting/);
		for (let i = 0; i < MAX_QUEUED_BUILDS_PER_ORG + 1; i++) {
			await enqueue("org1", i);
		}
	});
});
