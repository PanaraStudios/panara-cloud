import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
	addAgent,
	addMember,
	asAgent,
	asUser,
	grantMember,
	setup,
	type TestConvex,
} from "../test.setup";
import { hashContent } from "./deployedFile";

const V1 = "services:\n  web:\n    image: nginx:alpine\n";
const V2 = "services:\n  web:\n    image: nginx:1.27\n";
const V3 = "services:\n  web:\n    image: nginx:1.28\n";

const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "alice", "owner");
	await addMember(t, "org1", "bob", "member");
	const alice = asUser(t, "alice");
	const { environmentId } = await alice.mutation(api.projects.create, {
		organizationId: "org1",
		name: "Shop",
	});
	const composeId = await alice.mutation(api.compose.crud.create, {
		environmentId,
		name: "Stack",
		composeFile: V1,
	});
	const agent = asAgent(t, await addAgent(t));
	return {
		t,
		alice,
		bob: asUser(t, "bob"),
		agent,
		environmentId,
		composeId,
		target: { kind: "compose" as const, id: composeId as string },
	};
};

type Seeded = Awaited<ReturnType<typeof seed>>;

// Claims jobs until the compose deploy, finishing any other job first.
const claimDeploy = async (s: Seeded) => {
	for (let i = 0; i < 20; i++) {
		const next = await s.agent.mutation(api.agent.claimNext, {});
		if (!next) break;
		const lease = { jobId: next.jobId, leaseId: next.leaseId };
		if (
			next.spec.kind === "compose.deploy" ||
			next.spec.kind === "compose.redeploy"
		) {
			return lease;
		}
		await s.agent.mutation(api.agent.complete, {
			...lease,
			result: { kind: "none" },
		});
	}
	throw new Error("No compose deploy queued");
};

const succeed = (s: Seeded, lease: { jobId: Id<"jobs">; leaseId: string }) =>
	s.agent.mutation(api.agent.complete, { ...lease, result: { kind: "none" } });

// Edits made in the same millisecond as a job's start count as read by it.
const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

const deploy = async (s: Seeded) => {
	await tick();
	await s.alice.mutation(api.compose.deploy.deploy, { composeId: s.composeId });
	const lease = await claimDeploy(s);
	await succeed(s, lease);
	await tick();
};

const save = (s: Seeded, composeFile: string) =>
	s.alice.mutation(api.compose.crud.saveFile, {
		composeId: s.composeId,
		composeFile,
	});

const pending = (s: Seeded) =>
	s.alice.query(api.serviceEvents.pendingChanges, { target: s.target });

const rows = (t: TestConvex, composeId: Id<"compose">) =>
	t.run(async (ctx) => ({
		deployed: await ctx.db
			.query("composeDeployedFiles")
			.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
			.collect(),
		captures: await ctx.db
			.query("composeDeployCaptures")
			.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
			.collect(),
		hashes: await ctx.db
			.query("composeFileHashes")
			.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
			.collect(),
	}));

describe("the deployed compose file", () => {
	test("is taken when the agent claims the deploy and kept only once it succeeds", async () => {
		const s = await seed();
		await s.alice.mutation(api.compose.deploy.deploy, {
			composeId: s.composeId,
		});
		const lease = await claimDeploy(s);
		// Saved while the deploy runs: not what it deploys.
		await save(s, V2);
		let stored = await rows(s.t, s.composeId);
		expect(stored.deployed).toEqual([]);
		expect(stored.captures.map((c) => c.content)).toEqual([V1]);
		await succeed(s, lease);
		stored = await rows(s.t, s.composeId);
		expect(stored.captures).toEqual([]);
		expect(stored.deployed.map((d) => [d.content, d.jobId])).toEqual([
			[V1, lease.jobId],
		]);
		expect(stored.hashes[0]?.deployed).toBe(await hashContent(V1));
		expect(stored.hashes[0]?.saved).toBe(await hashContent(V2));
		const view = await s.alice.query(api.compose.deployedFile.get, {
			composeId: s.composeId,
		});
		expect(view).toMatchObject({ state: "known", deployed: V1, saved: V2 });
	});

	test("a failed deploy keeps the version deployed before it", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		await s.alice.mutation(api.compose.deploy.deploy, {
			composeId: s.composeId,
		});
		const lease = await claimDeploy(s);
		await s.agent.mutation(api.agent.fail, { ...lease, error: "boom" });
		const stored = await rows(s.t, s.composeId);
		expect(stored.captures).toEqual([]);
		expect(stored.deployed.map((d) => d.content)).toEqual([V1]);
		expect(stored.hashes[0]?.deployed).toBe(await hashContent(V1));
	});

	test("is unknown for a deploy made before it was kept", async () => {
		const s = await seed();
		await s.alice.mutation(api.compose.deploy.deploy, {
			composeId: s.composeId,
		});
		const lease = await claimDeploy(s);
		// As if an older release had claimed the job.
		await s.t.run(async (ctx) => {
			for (const row of await ctx.db.query("composeDeployCaptures").collect()) {
				await ctx.db.delete("composeDeployCaptures", row._id);
			}
		});
		await succeed(s, lease);
		await tick();
		await save(s, V2);
		expect(
			await s.alice.query(api.compose.deployedFile.get, {
				composeId: s.composeId,
			}),
		).toEqual({ state: "unknown", saved: V2 });
		const result = await pending(s);
		expect(result.events.map((e) => [e.type, e.discardable])).toEqual([
			["config.composeFile", false],
		]);
		expect(
			await s.alice.mutation(api.serviceEvents.discardPending, {
				target: s.target,
			}),
		).toEqual({ discarded: [], kept: ["config.composeFile"] });
		expect(
			await s.alice.query(api.compose.crud.getFile, { composeId: s.composeId }),
		).toBe(V2);
	});

	test("goes with the compose service", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		await s.alice.mutation(api.compose.deploy.deploy, {
			composeId: s.composeId,
		});
		await claimDeploy(s);
		let stored = await rows(s.t, s.composeId);
		expect(stored.deployed).toHaveLength(1);
		expect(stored.captures).toHaveLength(1);
		expect(stored.hashes).toHaveLength(1);
		await s.alice.mutation(api.compose.crud.remove, { composeId: s.composeId });
		stored = await rows(s.t, s.composeId);
		expect(stored).toEqual({ deployed: [], captures: [], hashes: [] });
	});
});

describe("pending compose file changes", () => {
	test("no longer count once the saved file is the deployed one again", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		await s.alice.mutation(api.compose.crud.update, {
			composeId: s.composeId,
			command: "compose up -d",
		});
		let result = await pending(s);
		expect(result.events.map((e) => e.type).sort()).toEqual([
			"config.advanced",
			"config.composeFile",
		]);
		await save(s, V3);
		await save(s, V1);
		result = await pending(s);
		// The command is still waiting for a deploy.
		expect(result.events.map((e) => e.type)).toEqual(["config.advanced"]);
		expect(result.primaryAction).toBe("deploy");
		const counts = await s.alice.query(api.serviceEvents.pendingChangeCounts, {
			organizationId: "org1",
			targets: [s.target],
		});
		expect(counts[0]?.pendingChangeCount).toBe(1);
	});

	test("a template import stays pending: it changed more than the file", async () => {
		const s = await seed();
		await deploy(s);
		await s.t.run((ctx) =>
			ctx.db.insert("serviceEvents", {
				organizationId: "org1",
				target: s.target,
				type: "config.composeFile",
				summary: "Compose file changed",
				details: { fields: ["template", "env", "domains", "mounts"] },
				appliesOnDeploy: true,
				reapply: "build",
			}),
		);
		const result = await pending(s);
		expect(result.events.map((e) => [e.type, e.discardable])).toEqual([
			["config.composeFile", false],
		]);
	});
});

describe("discardPending", () => {
	test("puts the deployed compose file back and reports what it can't undo", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		await s.alice.mutation(api.compose.crud.update, {
			composeId: s.composeId,
			command: "compose up -d",
		});
		const before = await pending(s);
		expect(before.events.map((e) => [e.type, e.discardable]).sort()).toEqual([
			["config.advanced", false],
			["config.composeFile", true],
		]);
		expect(
			await s.alice.mutation(api.serviceEvents.discardPending, {
				target: s.target,
			}),
		).toEqual({ discarded: ["config.composeFile"], kept: ["config.advanced"] });
		expect(
			await s.alice.query(api.compose.crud.getFile, { composeId: s.composeId }),
		).toBe(V1);
		const after = await pending(s);
		expect(after.events.map((e) => e.type)).toEqual(["config.advanced"]);
		const events = await s.alice.query(api.serviceEvents.list, {
			target: s.target,
			paginationOpts: { numItems: 10, cursor: null },
		});
		expect(events.page[0]).toMatchObject({
			type: "config.composeFile",
			actorId: "alice",
			summary: "Compose file changes discarded",
		});
	});

	test("saves made before a discard stay discarded when the file changes again", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		await save(s, V3);
		await s.alice.mutation(api.serviceEvents.discardPending, {
			target: s.target,
		});
		await tick();
		await save(s, V2);
		const result = await pending(s);
		expect(result.events.map((e) => [e.type, e.summary])).toEqual([
			["config.composeFile", "Compose file changed"],
		]);
		expect(result.count).toBe(1);
	});

	test("`types` limits it to the kinds asked for", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		expect(
			await s.alice.mutation(api.serviceEvents.discardPending, {
				target: s.target,
				types: ["config.env"],
			}),
		).toEqual({ discarded: [], kept: [] });
		expect(
			await s.alice.query(api.compose.crud.getFile, { composeId: s.composeId }),
		).toBe(V2);
	});

	test("needs the same permission as saving the file", async () => {
		const s = await seed();
		await deploy(s);
		await save(s, V2);
		// Bob may see the service but not change it.
		await grantMember(s.t, "org1", "bob", { services: [s.composeId] });
		await expect(
			s.bob.mutation(api.compose.crud.saveFile, {
				composeId: s.composeId,
				composeFile: V1,
			}),
		).rejects.toThrow();
		await expect(
			s.bob.mutation(api.serviceEvents.discardPending, { target: s.target }),
		).rejects.toThrow();
		expect(
			await s.alice.query(api.compose.crud.getFile, { composeId: s.composeId }),
		).toBe(V2);
		const outsider = asUser(s.t, "mallory");
		await addMember(s.t, "org2", "mallory", "owner");
		await expect(
			outsider.mutation(api.serviceEvents.discardPending, { target: s.target }),
		).rejects.toThrow();
		await expect(
			outsider.query(api.compose.deployedFile.get, { composeId: s.composeId }),
		).rejects.toThrow();
	});

	test("a repository's compose file has no deployed raw copy", async () => {
		const s = await seed();
		await deploy(s);
		await s.alice.mutation(api.compose.crud.setSource, {
			composeId: s.composeId,
			source: {
				type: "git",
				gitSource: {
					type: "git",
					url: "https://example.test/repo.git",
					branch: "main",
					buildPath: "/",
					submodules: false,
				},
			},
		});
		expect(
			await s.alice.query(api.compose.deployedFile.get, {
				composeId: s.composeId,
			}),
		).toEqual({ state: "git" });
		await deploy(s);
		expect((await rows(s.t, s.composeId)).deployed).toEqual([]);
	});
});
