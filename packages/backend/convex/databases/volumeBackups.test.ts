import { describe, expect, test } from "vitest";
import { api, internal } from "../_generated/api";
import {
	addMember,
	addServer,
	asUser,
	grantMember,
	setup,
} from "../test.setup";

const destinationArgs = {
	name: "minio",
	provider: "Minio",
	accessKey: "minio-access",
	secretAccessKey: "minio-secret",
	bucket: "backups",
	region: "us-east-1",
	endpoint: "http://203.0.113.5:9000",
	additionalFlags: [],
};

const COMPOSE =
	"services:\n  web:\n    image: nginx\nvolumes:\n  data: {}\n  shared:\n    name: shared-data\n";

const fields = (volumeName: string) => ({
	name: "nightly",
	volumeName,
	prefix: "",
	serviceName: "web",
	turnOff: false,
	cronExpression: "0 3 * * *",
	enabled: true,
});

// org1 (oldest membership) is the root organization; alice is the instance
// administrator, eve owns another organization.
const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "alice", "admin");
	await addMember(t, "org2", "eve", "owner");
	const alice = asUser(t, "alice");
	const eve = asUser(t, "eve");
	const other = await eve.mutation(api.projects.create, {
		organizationId: "org2",
		name: "Other",
	});
	const serverId = await addServer(t, "org2");
	const composeId = await eve.mutation(api.compose.crud.create, {
		environmentId: other.environmentId,
		name: "stack",
		serverId,
		composeFile: COMPOSE,
	});
	const compose = await t.run((ctx) => ctx.db.get("compose", composeId));
	const destinationId = await eve.action(api.databases.destinations.create, {
		organizationId: "org2",
		...destinationArgs,
	});
	const owner = { kind: "compose" as const, id: composeId };
	return { t, alice, eve, owner, appName: compose?.appName, destinationId };
};

describe("volume backups only touch the service's own volumes", () => {
	test("reserved and foreign volumes are refused; declared ones work", async () => {
		const { eve, owner, appName, destinationId } = await seed();
		const create = (volumeName: string) =>
			eve.mutation(api.databases.volumeBackups.create, {
				owner,
				destinationId,
				...fields(volumeName),
			});
		await expect(create("panara-cloud-convex-data")).rejects.toThrow(
			/reserved for Panara Cloud/,
		);
		await expect(create("someone-elses-data")).rejects.toThrow(
			/not a volume of this service/,
		);
		const id = await create(`${appName}_data`);
		await create("shared-data");
		await expect(
			eve.mutation(api.databases.volumeBackups.update, {
				volumeBackupId: id,
				destinationId,
				...fields("panara-cloud-convex-data"),
			}),
		).rejects.toThrow(/reserved for Panara Cloud/);
		await expect(
			eve.mutation(api.databases.volumeBackups.restore, {
				owner,
				serviceName: "web",
				destinationId,
				volumeName: "panara-cloud-convex-data",
				backupFile: "x.tar",
			}),
		).rejects.toThrow(/reserved for Panara Cloud/);
		await expect(
			eve.mutation(api.databases.volumeBackups.restore, {
				owner,
				serviceName: "web",
				destinationId,
				volumeName: "someone-elses-data",
				backupFile: "x.tar",
			}),
		).rejects.toThrow(/not a volume of this service/);
	});

	test("a compose file's volume name gives a scoped member no volume of a service outside their grants", async () => {
		const { t, eve, owner, destinationId } = await seed();
		const stack = await t.run((ctx) => ctx.db.get("compose", owner.id));
		if (!stack) throw new Error("expected the compose");
		const victimId = await eve.mutation(api.compose.crud.create, {
			environmentId: stack.environmentId,
			name: "victim",
			serverId: stack.serverId,
			composeFile: COMPOSE,
		});
		const victim = await t.run((ctx) => ctx.db.get("compose", victimId));
		const foreign = `${victim?.appName}_data`;
		const environment = await t.run((ctx) =>
			ctx.db.get("environments", stack.environmentId),
		);
		if (!environment) throw new Error("expected the environment");
		await addMember(t, "org2", "mallory", "member");
		const grants = (services: string[]) =>
			grantMember(t, "org2", "mallory", {
				projects: [environment.projectId],
				environments: [environment._id],
				services,
				flags: { canCreateServices: true },
			});
		await grants([owner.id]);
		const mallory = asUser(t, "mallory");
		await mallory.mutation(api.compose.crud.saveFile, {
			composeId: owner.id,
			composeFile: `services:\n  web:\n    image: nginx\nvolumes:\n  x:\n    name: ${foreign}\n`,
		});
		const create = (user: typeof mallory) =>
			user.mutation(api.databases.volumeBackups.create, {
				owner,
				destinationId,
				...fields(foreign),
			});
		const refused = /belongs to a service you don't have access to/;
		await expect(create(mallory)).rejects.toThrow(refused);
		await expect(
			mallory.mutation(api.databases.volumeBackups.restore, {
				owner,
				serviceName: "web",
				destinationId,
				volumeName: foreign,
				backupFile: "x.tar",
			}),
		).rejects.toThrow(refused);

		const volumeBackupId = await create(eve);
		await expect(
			mallory.mutation(api.databases.volumeBackups.runNow, { volumeBackupId }),
		).rejects.toThrow(refused);
		await expect(
			mallory.mutation(api.databases.volumeBackups.update, {
				volumeBackupId,
				destinationId,
				...fields(foreign),
			}),
		).rejects.toThrow(refused);
		expect(await t.run((ctx) => ctx.db.query("jobs").collect())).toEqual([]);

		await grants([owner.id, victimId]);
		await expect(
			mallory.mutation(api.databases.volumeBackups.runNow, { volumeBackupId }),
		).resolves.toEqual(expect.any(String));
	});

	test("a schedule saved for another service's volume does not run while a member of this service cannot reach that one", async () => {
		const { t, eve, owner, appName, destinationId } = await seed();
		const stack = await t.run((ctx) => ctx.db.get("compose", owner.id));
		if (!stack) throw new Error("expected the compose");
		const victimId = await eve.mutation(api.compose.crud.create, {
			environmentId: stack.environmentId,
			name: "victim",
			serverId: stack.serverId,
			composeFile: COMPOSE,
		});
		const victim = await t.run((ctx) => ctx.db.get("compose", victimId));
		const foreign = `${victim?.appName}_data`;
		await eve.mutation(api.compose.crud.saveFile, {
			composeId: owner.id,
			composeFile: `services:\n  web:\n    image: nginx\nvolumes:\n  x:\n    name: ${foreign}\n`,
		});
		await addMember(t, "org2", "mallory", "member");
		await grantMember(t, "org2", "mallory", { services: [owner.id] });
		// As saving stored it before it checked the volume's name.
		const stored = (volumeName: string) =>
			t.run((ctx) =>
				ctx.db.insert("volumeBackups", {
					organizationId: "org2",
					owner,
					destinationId,
					...fields(volumeName),
					generation: 0,
				}),
			);
		const fire = async (volumeBackupId: Awaited<ReturnType<typeof stored>>) => {
			const row = await t.run((ctx) =>
				ctx.db.get("volumeBackups", volumeBackupId),
			);
			await t.mutation(internal.databases.volumeBackups.fire, {
				volumeBackupId,
				generation: row?.generation ?? 0,
			});
			return await t.run((ctx) => ctx.db.get("volumeBackups", volumeBackupId));
		};
		const jobs = () => t.run((ctx) => ctx.db.query("jobs").collect());
		const messages = async () =>
			(
				await t.run((ctx) =>
					ctx.db.system.query("_scheduled_functions").collect(),
				)
			).flatMap((scheduled) => {
				const event = (
					scheduled.args[0] as { event?: { errorMessage?: string } }
				)?.event;
				return event?.errorMessage ? [event.errorMessage] : [];
			});

		const id = await stored(foreign);
		const skipped = await fire(id);
		expect(await jobs()).toEqual([]);
		expect(skipped).toMatchObject({ enabled: true, generation: 1 });
		expect(skipped?.nextRunAt).toEqual(expect.any(Number));
		expect(await messages()).toEqual([
			"The scheduled backup did not run: the volume belongs to another service, and a member with access to this service has no access to that one. Back the volume up from the service it belongs to, or give that member access to it.",
		]);

		// The service's own project volume is not held to anyone's grants.
		await fire(await stored(`${appName}_data`));
		expect(await jobs()).toHaveLength(1);

		await grantMember(t, "org2", "mallory", {
			services: [owner.id, victimId],
		});
		await fire(id);
		expect(await jobs()).toHaveLength(2);
		expect(await messages()).toHaveLength(1);
	});

	test("a schedule for another service's volume runs when only owners and admins can reach the service", async () => {
		const { t, eve, owner, destinationId } = await seed();
		const stack = await t.run((ctx) => ctx.db.get("compose", owner.id));
		if (!stack) throw new Error("expected the compose");
		const victimId = await eve.mutation(api.compose.crud.create, {
			environmentId: stack.environmentId,
			name: "victim",
			serverId: stack.serverId,
			composeFile: COMPOSE,
		});
		const victim = await t.run((ctx) => ctx.db.get("compose", victimId));
		const foreign = `${victim?.appName}_data`;
		await eve.mutation(api.compose.crud.saveFile, {
			composeId: owner.id,
			composeFile: `services:\n  web:\n    image: nginx\nvolumes:\n  x:\n    name: ${foreign}\n`,
		});
		// A member granted something else, and an admin with an old grants row.
		await addMember(t, "org2", "mallory", "member");
		await grantMember(t, "org2", "mallory", { services: [victimId] });
		await addMember(t, "org2", "trent", "admin");
		await grantMember(t, "org2", "trent", { services: [owner.id] });
		const volumeBackupId = await eve.mutation(
			api.databases.volumeBackups.create,
			{ owner, destinationId, ...fields(foreign) },
		);
		const row = await t.run((ctx) =>
			ctx.db.get("volumeBackups", volumeBackupId),
		);
		await t.mutation(internal.databases.volumeBackups.fire, {
			volumeBackupId,
			generation: row?.generation ?? 0,
		});
		expect(await t.run((ctx) => ctx.db.query("jobs").collect())).toHaveLength(
			1,
		);
	});

	test("an existing backup of a foreign volume is disabled when it fires", async () => {
		const { t, owner, destinationId } = await seed();
		const id = await t.run((ctx) =>
			ctx.db.insert("volumeBackups", {
				organizationId: "org2",
				owner,
				destinationId,
				...fields("panara-cloud-convex-data"),
				generation: 0,
			}),
		);
		await t.mutation(internal.databases.volumeBackups.fire, {
			volumeBackupId: id,
			generation: 0,
		});
		const row = await t.run((ctx) => ctx.db.get("volumeBackups", id));
		expect(row?.enabled).toBe(false);
		expect(await t.run((ctx) => ctx.db.query("jobs").collect())).toEqual([]);
	});

	test("the instance administrator keeps backing up any volume of the panel host but the panel's own", async () => {
		const { alice } = await seed();
		const root = await alice.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Root",
		});
		const composeId = await alice.mutation(api.compose.crud.create, {
			environmentId: root.environmentId,
			name: "stack",
			composeFile: COMPOSE,
		});
		const destinationId = await alice.action(
			api.databases.destinations.create,
			{ organizationId: "org1", ...destinationArgs },
		);
		expect(
			await alice.mutation(api.databases.volumeBackups.create, {
				owner: { kind: "compose", id: composeId },
				destinationId,
				...fields("some-other-host-volume"),
			}),
		).toBeTruthy();
		// The panel's database is backed up by panel backups only.
		await expect(
			alice.mutation(api.databases.volumeBackups.create, {
				owner: { kind: "compose", id: composeId },
				destinationId,
				...fields("panara-cloud-convex-data"),
			}),
		).rejects.toThrow(/reserved for Panara Cloud/);
	});
});
