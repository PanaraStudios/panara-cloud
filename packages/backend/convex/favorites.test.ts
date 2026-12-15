import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { MAX_FAVORITES } from "./favorites";
import {
	addMember,
	addServer,
	asUser,
	bootstrapAdmin,
	grantMember,
	setup,
	type TestConvex,
} from "./test.setup";

const org = "org1";

const seed = async (t: TestConvex) => {
	await addMember(t, org, "alice", "owner");
	const alice = asUser(t, "alice");
	const { projectId } = await alice.mutation(api.projects.create, {
		organizationId: org,
		name: "Shop",
	});
	const [environment] = await alice.query(api.environments.list, {
		projectId,
	});
	if (!environment) throw new Error("no environment");
	const applicationId = await alice.mutation(
		api.applications.applications.create,
		{ environmentId: environment._id, name: "Web", appName: "web" },
	);
	const serverId = await addServer(t, org);
	return { alice, projectId, applicationId, serverId };
};

describe("favorites", () => {
	test("pins list in the order pinned, once each, and unpin removes them", async () => {
		const t = setup();
		const { alice, projectId, applicationId, serverId } = await seed(t);
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "server",
			targetId: serverId,
		});
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "service",
			targetId: applicationId,
		});
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "project",
			targetId: projectId,
		});
		// Pinning again changes nothing.
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "server",
			targetId: serverId,
		});
		expect(
			await alice.query(api.favorites.list, { organizationId: org }),
		).toEqual([
			{ kind: "server", targetId: serverId },
			{ kind: "service", targetId: applicationId },
			{ kind: "project", targetId: projectId },
		]);
		await alice.mutation(api.favorites.unpin, {
			organizationId: org,
			kind: "service",
			targetId: applicationId,
		});
		expect(
			(await alice.query(api.favorites.list, { organizationId: org })).map(
				(row) => row.kind,
			),
		).toEqual(["server", "project"]);
	});

	test("each person sees only their own pins, and outsiders get nothing", async () => {
		const t = setup();
		const { alice, projectId } = await seed(t);
		await addMember(t, org, "carol", "admin");
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "project",
			targetId: projectId,
		});
		const carol = asUser(t, "carol");
		expect(
			await carol.query(api.favorites.list, { organizationId: org }),
		).toEqual([]);
		// Carol's unpin does not reach Alice's row.
		await carol.mutation(api.favorites.unpin, {
			organizationId: org,
			kind: "project",
			targetId: projectId,
		});
		expect(
			await alice.query(api.favorites.list, { organizationId: org }),
		).toHaveLength(1);
		await expect(
			asUser(t, "mallory").query(api.favorites.list, { organizationId: org }),
		).rejects.toThrow(/Not a member/);
		await expect(
			asUser(t, "mallory").mutation(api.favorites.pin, {
				organizationId: org,
				kind: "project",
				targetId: projectId,
			}),
		).rejects.toThrow(/Not a member/);
	});

	test("only what the caller may open can be pinned, and lost access hides a pin", async () => {
		const t = setup();
		const { projectId, applicationId, serverId } = await seed(t);
		await addMember(t, org, "bob", "member");
		const bob = asUser(t, "bob");
		for (const [kind, targetId] of [
			["project", projectId],
			["service", applicationId],
			["server", serverId],
			["server", "local"],
		] as const) {
			await expect(
				bob.mutation(api.favorites.pin, {
					organizationId: org,
					kind,
					targetId,
				}),
				`${kind} ${targetId}`,
			).rejects.toThrow(/nothing to pin/);
		}
		await grantMember(t, org, "bob", {
			projects: [projectId],
			services: [applicationId],
		});
		await bob.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "service",
			targetId: applicationId,
		});
		await bob.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "project",
			targetId: projectId,
		});
		await grantMember(t, org, "bob", { projects: [projectId], services: [] });
		expect(
			await bob.query(api.favorites.list, { organizationId: org }),
		).toEqual([{ kind: "project", targetId: projectId }]);
	});

	test("a pin of something deleted or in another organization is not listed", async () => {
		const t = setup();
		const { alice, applicationId } = await seed(t);
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "service",
			targetId: applicationId,
		});
		await t.run(async (ctx) => {
			const id = ctx.db.normalizeId("applications", applicationId);
			if (id) await ctx.db.delete("applications", id);
		});
		expect(
			await alice.query(api.favorites.list, { organizationId: org }),
		).toEqual([]);

		await addMember(t, "org2", "alice", "owner");
		const { projectId: elsewhere } = await alice.mutation(api.projects.create, {
			organizationId: "org2",
			name: "Elsewhere",
		});
		await expect(
			alice.mutation(api.favorites.pin, {
				organizationId: org,
				kind: "project",
				targetId: elsewhere,
			}),
		).rejects.toThrow(/nothing to pin/);
		await expect(
			alice.mutation(api.favorites.pin, {
				organizationId: org,
				kind: "project",
				targetId: "not-an-id",
			}),
		).rejects.toThrow(/nothing to pin/);
	});

	test("the panel host can be pinned by the instance administrator only", async () => {
		const t = setup();
		const { alice } = await seed(t);
		await expect(
			alice.mutation(api.favorites.pin, {
				organizationId: org,
				kind: "server",
				targetId: "local",
			}),
		).rejects.toThrow(/nothing to pin/);
		await bootstrapAdmin(t, "alice", "alice@example.test");
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "server",
			targetId: "local",
		});
		expect(
			await alice.query(api.favorites.list, { organizationId: org }),
		).toEqual([{ kind: "server", targetId: "local" }]);
	});

	test(`at most ${MAX_FAVORITES} pins; pins of deleted things make room`, async () => {
		const t = setup();
		const { alice } = await seed(t);
		const projects: string[] = [];
		for (let index = 0; index < MAX_FAVORITES + 1; index++) {
			const { projectId } = await alice.mutation(api.projects.create, {
				organizationId: org,
				name: `P${index}`,
			});
			projects.push(projectId);
		}
		for (const projectId of projects.slice(0, MAX_FAVORITES)) {
			await alice.mutation(api.favorites.pin, {
				organizationId: org,
				kind: "project",
				targetId: projectId,
			});
		}
		const last = projects[MAX_FAVORITES] ?? "";
		await expect(
			alice.mutation(api.favorites.pin, {
				organizationId: org,
				kind: "project",
				targetId: last,
			}),
		).rejects.toThrow(/up to 20 favorites/);
		await t.run(async (ctx) => {
			const id = ctx.db.normalizeId("projects", projects[0] ?? "");
			if (id) await ctx.db.delete("projects", id);
		});
		await alice.mutation(api.favorites.pin, {
			organizationId: org,
			kind: "project",
			targetId: last,
		});
		const listed = await alice.query(api.favorites.list, {
			organizationId: org,
		});
		expect(listed).toHaveLength(MAX_FAVORITES);
		expect(listed.at(-1)).toEqual({ kind: "project", targetId: last });
	});
});
