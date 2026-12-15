import { describe, expect, test } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
	addAgent,
	addMember,
	addServer,
	asAgent,
	asUser,
	grantMember,
	markDeployed,
	setup,
	type TestConvex,
} from "../test.setup";
import { enqueueJob } from "./jobs";

const specOf = (t: TestConvex, jobId: Id<"jobs">) =>
	t.run(async (ctx) => (await ctx.db.get("jobs", jobId))?.spec);

// The instance's root organization is org1 (oldest membership).
const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "admin", "admin");
	await addMember(t, "org1", "bob", "member");
	await addMember(t, "org2", "eve", "owner");
	const serverId = await t.run((ctx) =>
		ctx.db.insert("servers", {
			organizationId: "org2",
			name: "eve's",
			ipAddress: "10.0.0.5",
			port: 22,
			username: "root",
			serverType: "deploy",
			buildsConcurrency: 1,
			enableDockerCleanup: true,
		}),
	);
	return { t, serverId };
};

const createApp = async (
	t: TestConvex,
	userId: string,
	organizationId: string,
	serverId?: Id<"servers">,
) => {
	const { environmentId } = await asUser(t, userId).mutation(
		api.projects.create,
		{ organizationId, name: "Shop" },
	);
	return await asUser(t, userId).mutation(
		api.applications.applications.create,
		{
			environmentId,
			name: "Web",
			...(serverId ? { serverId } : {}),
		},
	);
};

const createDatabase = async (
	t: TestConvex,
	userId: string,
	organizationId: string,
	serverId?: Id<"servers">,
) => {
	const { environmentId } = await asUser(t, userId).mutation(
		api.projects.create,
		{ organizationId, name: "Data" },
	);
	return await asUser(t, userId).action(api.databases.databases.create, {
		environmentId,
		engine: "postgres",
		name: "pg",
		...(serverId ? { serverId } : {}),
	});
};

describe("application and database jobs carry the trusted flag only for the instance admin", () => {
	test("root organization admins' jobs are trusted and the agent sees it", async () => {
		const { t } = await seed();
		const admin = asUser(t, "admin");
		const applicationId = await createApp(t, "admin", "org1");
		await markDeployed(t, "applications", applicationId);
		for (const fn of [
			api.applications.deploy.start,
			api.applications.deploy.reload,
		]) {
			const jobId = await admin.mutation(fn, { applicationId });
			expect(await specOf(t, jobId)).toMatchObject({ trusted: true });
		}
		const databaseId = await createDatabase(t, "admin", "org1");
		await markDeployed(t, "databases", databaseId);
		for (const fn of [
			api.databases.databases.deploy,
			api.databases.databases.start,
			api.databases.databases.reload,
			api.databases.databases.rebuild,
		]) {
			const jobId = await admin.mutation(fn, { databaseId });
			expect(await specOf(t, jobId)).toMatchObject({ trusted: true });
		}

		const agent = asAgent(t, await addAgent(t));
		const claim = await agent.mutation(api.agent.claimNext, {});
		expect(claim?.spec).toMatchObject({ trusted: true });
	});

	test("root organization members and other organizations' owners are not trusted", async () => {
		const { t, serverId } = await seed();
		const applicationId = await createApp(t, "admin", "org1");
		await markDeployed(t, "applications", applicationId);
		await grantMember(t, "org1", "bob", { services: [applicationId] });
		const bobJob = await asUser(t, "bob").mutation(
			api.applications.deploy.start,
			{ applicationId },
		);
		expect(await specOf(t, bobJob)).not.toHaveProperty("trusted");

		const eveApp = await createApp(t, "eve", "org2", serverId);
		await markDeployed(t, "applications", eveApp);
		const eveJob = await asUser(t, "eve").mutation(
			api.applications.deploy.reload,
			{ applicationId: eveApp },
		);
		expect(await specOf(t, eveJob)).not.toHaveProperty("trusted");
		const eveDb = await createDatabase(t, "eve", "org2", serverId);
		const dbJob = await asUser(t, "eve").mutation(
			api.databases.databases.deploy,
			{ databaseId: eveDb },
		);
		expect(await specOf(t, dbJob)).not.toHaveProperty("trusted");
	});

	test("the flag is recomputed at enqueue: forged for others, kept for root webhooks", async () => {
		const { t, serverId } = await seed();
		const eveApp = await createApp(t, "eve", "org2", serverId);
		const rootApp = await createApp(t, "admin", "org1");
		const [forged, webhook] = await t.run(async (ctx) => [
			await enqueueJob(ctx, {
				organizationId: "org2",
				partition: serverId,
				group: `application:${eveApp}`,
				spec: {
					kind: "application.deploy",
					applicationId: eveApp,
					trusted: true,
				},
				idempotent: false,
			}),
			await enqueueJob(ctx, {
				organizationId: "org1",
				partition: "local",
				group: `application:${rootApp}`,
				spec: { kind: "application.deploy", applicationId: rootApp },
				idempotent: false,
			}),
		]);
		expect(await specOf(t, forged)).not.toHaveProperty("trusted");
		expect(await specOf(t, webhook)).toMatchObject({ trusted: true });
	});

	// A deploy nobody requested (webhook, git push) runs whatever was last
	// saved with the instance administrator's host settings.
	const webhookDeploy = async (
		t: TestConvex,
		applicationId: Id<"applications">,
	) => {
		const url = await asUser(t, "admin").query(
			api.applications.applications.getWebhookUrl,
			{ applicationId },
		);
		const jobId = await t.mutation(internal.applications.webhooks.enqueue, {
			applicationId,
			refreshToken: url.split("/").pop() as string,
			title: "push",
		});
		return await specOf(t, jobId as Id<"jobs">);
	};

	test("a member's edit makes an application's webhook deploys untrusted until an admin saves again", async () => {
		const { t } = await seed();
		const admin = asUser(t, "admin");
		const bob = asUser(t, "bob");
		const applicationId = await createApp(t, "admin", "org1");
		await admin.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "nginx:alpine",
		});
		await admin.mutation(api.applications.applications.update, {
			applicationId,
			autoDeploy: true,
		});
		expect(await webhookDeploy(t, applicationId)).toMatchObject({
			trusted: true,
		});

		await grantMember(t, "org1", "bob", {
			services: [applicationId],
			flags: { canCreateServices: true },
		});
		await bob.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "example/theirs:1",
		});
		expect(await webhookDeploy(t, applicationId)).not.toHaveProperty("trusted");
		// The author is kept apart from the event trail, which is pruned.
		await t.run(async (ctx) => {
			for (const event of await ctx.db.query("serviceEvents").collect()) {
				await ctx.db.delete("serviceEvents", event._id);
			}
		});
		expect(await webhookDeploy(t, applicationId)).not.toHaveProperty("trusted");

		await admin.mutation(api.applications.applications.update, {
			applicationId,
			command: "nginx",
		});
		expect(await webhookDeploy(t, applicationId)).toMatchObject({
			trusted: true,
		});
	});

	// The agent is handed what is saved when it claims the job, not what was
	// saved when the job was queued.
	test("a job queued as trusted is handed over untrusted once a member changed the service", async () => {
		const { t } = await seed();
		const admin = asUser(t, "admin");
		const bob = asUser(t, "bob");
		const agent = asAgent(t, await addAgent(t));
		const claimed = async () => {
			const claim = await agent.mutation(api.agent.claimNext, {});
			await agent.mutation(api.agent.fail, {
				jobId: claim?.jobId as Id<"jobs">,
				leaseId: claim?.leaseId as string,
				error: "not run",
			});
			return claim?.spec;
		};
		const applicationId = await createApp(t, "admin", "org1");
		await admin.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "nginx:alpine",
		});
		await admin.mutation(api.applications.applications.update, {
			applicationId,
			autoDeploy: true,
		});
		await grantMember(t, "org1", "bob", {
			services: [applicationId],
			flags: { canCreateServices: true },
		});
		const theirs = () =>
			bob.action(api.applications.applications.saveDockerSource, {
				applicationId,
				image: "example/theirs:1",
			});

		expect(await webhookDeploy(t, applicationId)).toMatchObject({
			trusted: true,
		});
		await theirs();
		expect(await claimed()).not.toHaveProperty("trusted");

		// The administrator who asks for a deploy vouches for what is saved
		// then, the member's earlier edit included, but not for a later one.
		await markDeployed(t, "applications", applicationId);
		await admin.mutation(api.applications.deploy.start, { applicationId });
		expect(await claimed()).toMatchObject({ trusted: true });
		const requested = await admin.mutation(api.applications.deploy.start, {
			applicationId,
		});
		expect(await specOf(t, requested)).toMatchObject({ trusted: true });
		await theirs();
		expect(await claimed()).not.toHaveProperty("trusted");

		const databaseId = await createDatabase(t, "admin", "org1");
		await markDeployed(t, "databases", databaseId);
		await admin.mutation(api.databases.databases.reload, { databaseId });
		await grantMember(t, "org1", "bob", {
			services: [applicationId, databaseId],
			flags: { canCreateServices: true },
		});
		await bob.mutation(api.databases.databases.update, {
			databaseId,
			command: "postgres -c fsync=off",
		});
		expect(await claimed()).not.toHaveProperty("trusted");
	});

	// The agent reads the settings after it has claimed the job, so the answer
	// that carries them says whether they may run as trusted.
	test("settings a member saves after the claim are handed over as untrusted", async () => {
		const { t } = await seed();
		const admin = asUser(t, "admin");
		const bob = asUser(t, "bob");
		const agent = asAgent(t, await addAgent(t));
		const claimed = async () => {
			const claim = await agent.mutation(api.agent.claimNext, {});
			expect(claim?.spec).toMatchObject({ trusted: true });
			return {
				jobId: claim?.jobId as Id<"jobs">,
				leaseId: claim?.leaseId as string,
			};
		};
		const release = (lease: { jobId: Id<"jobs">; leaseId: string }) =>
			agent.mutation(api.agent.fail, { ...lease, error: "not run" });

		const applicationId = await createApp(t, "admin", "org1");
		await admin.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "nginx:alpine",
		});
		const databaseId = await createDatabase(t, "admin", "org1");
		await grantMember(t, "org1", "bob", {
			services: [applicationId, databaseId],
			flags: { canCreateServices: true },
		});
		const theirs = () =>
			bob.mutation(api.applications.applications.update, {
				applicationId,
				command: "theirs",
			});

		await admin.mutation(api.applications.deploy.deploy, { applicationId });
		let lease = await claimed();
		expect(
			await agent.query(api.applications.agent.getDeployContext, lease),
		).toMatchObject({ trusted: true });
		await theirs();
		expect(
			await agent.query(api.applications.agent.getDeployContext, lease),
		).toMatchObject({ service: { command: "theirs" }, trusted: false });
		await release(lease);

		await markDeployed(t, "applications", applicationId);
		await admin.mutation(api.applications.deploy.start, { applicationId });
		lease = await claimed();
		expect(
			await agent.query(api.applications.agent.getServiceContext, lease),
		).toMatchObject({ trusted: true });
		await theirs();
		expect(
			await agent.query(api.applications.agent.getServiceContext, lease),
		).toMatchObject({ trusted: false });
		await release(lease);

		await admin.mutation(api.databases.databases.deploy, { databaseId });
		lease = await claimed();
		expect(
			await agent.query(api.databases.agent.getServiceContext, lease),
		).toMatchObject({ trusted: true });
		await bob.mutation(api.databases.databases.update, {
			databaseId,
			command: "postgres -c fsync=off",
		});
		expect(
			await agent.query(api.databases.agent.getServiceContext, lease),
		).toMatchObject({
			deploy: { command: "postgres -c fsync=off" },
			trusted: false,
		});
		await release(lease);
	});

	// A rollback repeats a deploy. Its snapshot is what that deploy read, not
	// what happens to be saved when the build ends.
	describe("a rollback after a member saved an edit during an administrator's build", () => {
		// `handsBack` is given the snapshot this deploy's context issued and
		// the one an earlier deploy of the same application was issued.
		const built = async (
			handsBack: (issued: string, earlier: string) => string | undefined,
		) => {
			const { t } = await seed();
			const admin = asUser(t, "admin");
			const agent = asAgent(t, await addAgent(t));
			const claimed = async () => {
				const claim = await agent.mutation(api.agent.claimNext, {});
				expect(claim?.spec).toMatchObject({ trusted: true });
				return {
					jobId: claim?.jobId as Id<"jobs">,
					leaseId: claim?.leaseId as string,
				};
			};
			const applicationId = await createApp(t, "admin", "org1");
			await admin.action(api.applications.applications.saveDockerSource, {
				applicationId,
				image: "nginx:alpine",
			});
			await admin.mutation(api.applications.applications.saveRollbackSettings, {
				applicationId,
				enabled: true,
				keep: 2,
			});
			await admin.mutation(api.applications.applications.update, {
				applicationId,
				command: "ours",
			});
			await grantMember(t, "org1", "bob", {
				services: [applicationId],
				flags: { canCreateServices: true },
			});

			await admin.mutation(api.applications.deploy.deploy, { applicationId });
			const earlierLease = await claimed();
			const earlier = await agent.query(
				api.applications.agent.getDeployContext,
				earlierLease,
			);
			await agent.mutation(api.agent.complete, {
				...earlierLease,
				result: { kind: "none" },
			});

			await admin.mutation(api.applications.deploy.deploy, { applicationId });
			const lease = await claimed();
			const context = await agent.query(
				api.applications.agent.getDeployContext,
				lease,
			);
			expect(context).toMatchObject({
				service: { command: "ours" },
				trusted: true,
			});
			const snapshot = handsBack(
				context?.rollback?.snapshot as string,
				earlier?.rollback?.snapshot as string,
			);
			await asUser(t, "bob").mutation(api.applications.applications.update, {
				applicationId,
				command: "theirs",
			});
			await agent.action(api.applications.agent.recordRollback, {
				...lease,
				version: 1,
				image: "web:v1",
				localTag: "web:v1",
				...(snapshot === undefined ? {} : { snapshot }),
			});
			await agent.mutation(api.agent.complete, {
				...lease,
				result: { kind: "none" },
			});

			const [row] = await admin.query(api.applications.rollbacks.list, {
				applicationId,
			});
			await admin.mutation(api.applications.rollbacks.rollback, {
				rollbackId: row?._id as Id<"applicationRollbacks">,
			});
			return await agent.query(
				api.applications.agent.getRollbackContext,
				await claimed(),
			);
		};

		test("restores what the build deployed, as trusted", async () => {
			expect(await built((issued) => issued)).toMatchObject({
				snapshot: { service: { command: "ours" } },
				trusted: true,
			});
		});

		// A rollback runs its snapshot with the trust written in it, so the
		// backend keeps only the text it issued for this deploy.
		test("keeps nothing an agent hands back that the deploy's read did not issue, and runs the saved settings as untrusted", async () => {
			const forged = JSON.stringify({
				env: "",
				projectEnv: "",
				environmentEnv: "",
				service: { command: "forged", mounts: [] },
				trusted: true,
			});
			for (const handsBack of [
				() => forged,
				(issued: string) => `${issued.slice(0, issued.indexOf("."))}.${forged}`,
				(issued: string) =>
					issued.replace('"command":"ours"', '"command":"forged"'),
				(issued: string) => issued.slice(issued.indexOf(".") + 1),
				(issued: string) => `.${issued.slice(issued.indexOf(".") + 1)}`,
				(issued: string) => `not base64!${issued.slice(issued.indexOf("."))}`,
				(_issued: string, earlier: string) => earlier,
				() => "",
			]) {
				const context = await built(handsBack);
				expect(context).toMatchObject({
					snapshot: { service: { command: "theirs" } },
					trusted: false,
				});
				expect(JSON.stringify(context)).not.toContain("forged");
			}
		});

		// An agent one release older hands no snapshot back, and the backend
		// can only take what is saved when the build ends.
		test("runs the member's settings as untrusted when the agent reported no snapshot", async () => {
			expect(await built(() => undefined)).toMatchObject({
				snapshot: { service: { command: "theirs" } },
				trusted: false,
			});
		});
	});

	test("a database's job without a requester follows its last author too", async () => {
		const { t } = await seed();
		const databaseId = await createDatabase(t, "admin", "org1");
		const enqueue = () =>
			t.run((ctx) =>
				enqueueJob(ctx, {
					organizationId: "org1",
					partition: "local",
					group: `postgres:${databaseId}`,
					spec: { kind: "databases.deploy", databaseId },
					idempotent: true,
				}),
			);
		expect(await specOf(t, await enqueue())).toMatchObject({ trusted: true });
		await grantMember(t, "org1", "bob", {
			services: [databaseId],
			flags: { canCreateServices: true },
		});
		await asUser(t, "bob").mutation(api.databases.databases.update, {
			databaseId,
			command: "postgres -c fsync=off",
		});
		expect(await specOf(t, await enqueue())).not.toHaveProperty("trusted");
	});

	test("a service last edited before authors were kept is judged by its event trail", async () => {
		const { t } = await seed();
		const applicationId = await createApp(t, "admin", "org1");
		const forget = () =>
			t.run(async (ctx) => {
				for (const row of await ctx.db.query("serviceAuthors").collect()) {
					await ctx.db.delete("serviceAuthors", row._id);
				}
			});
		const enqueue = () =>
			t.run((ctx) =>
				enqueueJob(ctx, {
					organizationId: "org1",
					partition: "local",
					group: `application:${applicationId}`,
					spec: { kind: "application.deploy", applicationId },
					idempotent: false,
				}),
			);
		await grantMember(t, "org1", "bob", {
			services: [applicationId],
			flags: { canCreateServices: true },
		});
		await asUser(t, "bob").mutation(api.applications.applications.update, {
			applicationId,
			command: "sh",
		});
		await forget();
		expect(await specOf(t, await enqueue())).not.toHaveProperty("trusted");

		// With no author on record anywhere, the administrator's older
		// services keep deploying as before.
		await t.run(async (ctx) => {
			for (const event of await ctx.db.query("serviceEvents").collect()) {
				await ctx.db.delete("serviceEvents", event._id);
			}
		});
		expect(await specOf(t, await enqueue())).toMatchObject({ trusted: true });
	});

	test("a member's duplicate of an administrator's service is the member's", async () => {
		const { t } = await seed();
		const { environmentId } = await asUser(t, "admin").mutation(
			api.projects.create,
			{ organizationId: "org1", name: "Shop" },
		);
		// A member cannot place a copy on the panel host.
		const serverId = await addServer(t, "org1");
		const applicationId = await asUser(t, "admin").mutation(
			api.applications.applications.create,
			{ environmentId, name: "Web", serverId },
		);
		const databaseId = await asUser(t, "admin").action(
			api.databases.databases.create,
			{ environmentId, engine: "postgres", name: "pg", serverId },
		);
		await grantMember(t, "org1", "bob", {
			environments: [environmentId],
			services: [applicationId, databaseId],
			flags: { canCreateProjects: true, canCreateServices: true },
		});
		const copy = await asUser(t, "bob").action(
			api.platform.projectTransferNode.duplicate,
			{
				sourceEnvironmentId: environmentId,
				name: "Mine",
				includeServices: true,
				selectedServices: [
					{ id: applicationId, type: "application" },
					{ id: databaseId, type: "postgres" },
				],
				duplicateInSameProject: false,
			},
		);
		const copies = await t.run(async (ctx) => ({
			application: await ctx.db
				.query("applications")
				.withIndex("by_environmentId", (q) =>
					q.eq("environmentId", copy.environmentId),
				)
				.unique(),
			database: await ctx.db
				.query("databases")
				.withIndex("by_environmentId", (q) =>
					q.eq("environmentId", copy.environmentId),
				)
				.unique(),
		}));
		const [applicationJob, databaseJob] = await t.run(async (ctx) => [
			await enqueueJob(ctx, {
				organizationId: "org1",
				partition: serverId,
				group: `application:${copies.application?._id}`,
				spec: {
					kind: "application.deploy",
					applicationId: copies.application?._id as Id<"applications">,
				},
				idempotent: false,
			}),
			await enqueueJob(ctx, {
				organizationId: "org1",
				partition: serverId,
				group: `postgres:${copies.database?._id}`,
				spec: {
					kind: "databases.deploy",
					databaseId: copies.database?._id as Id<"databases">,
				},
				idempotent: true,
			}),
		]);
		expect(await specOf(t, applicationJob)).not.toHaveProperty("trusted");
		expect(await specOf(t, databaseJob)).not.toHaveProperty("trusted");
	});

	test("deleting the service deletes its author row", async () => {
		const { t } = await seed();
		const applicationId = await createApp(t, "admin", "org1");
		const databaseId = await createDatabase(t, "admin", "org1");
		const rows = () =>
			t.run(
				async (ctx) => (await ctx.db.query("serviceAuthors").collect()).length,
			);
		expect(await rows()).toBe(2);
		await asUser(t, "admin").mutation(api.applications.applications.remove, {
			applicationId,
		});
		await asUser(t, "admin").mutation(api.databases.databases.remove, {
			databaseId,
		});
		expect(await rows()).toBe(0);
	});
});
