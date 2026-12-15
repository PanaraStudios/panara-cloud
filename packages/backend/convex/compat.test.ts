/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import previousSchema from "../compat/v0.1.6/schema";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getRootOrganizationId } from "./infra/access";
import schema from "./schema";
import {
	addAgent,
	addMember,
	addServer,
	asAgent,
	asUser,
	bootstrapAdmin,
	grantMember,
	SITE_URL,
	setup,
	type TestConvex,
} from "./test.setup";

// Rolling back to the previous release keeps the database, and Convex
// checks every stored document against that release's schema: one it
// rejects fails the rollback ("Schema validation failed"), and the jobs
// table keeps the newest job of each kind for good. What this release
// stores must stay in a shape the previous release accepts.

const previous = () =>
	convexTest(previousSchema, import.meta.glob("./_generated/*.{js,ts}"));

type Stored = { table: string; doc: Record<string, unknown> };

// Every document of every table, without the system fields.
const storedDocuments = async (t: TestConvex): Promise<Stored[]> =>
	await t.run(async (ctx) => {
		const out: Stored[] = [];
		for (const table of Object.keys(schema.tables)) {
			const docs = await ctx.db
				.query(table as keyof typeof schema.tables)
				.collect();
			for (const doc of docs) {
				const { _id, _creationTime, ...rest } = doc as Record<string, unknown>;
				out.push({ table, doc: rest });
			}
		}
		return out;
	});

// The confirm-identity, audit log and root organization tables.
const SECURITY_TABLES = [
	"auditEvents",
	"stepUpGrants",
	"signInProofs",
	"totpCodeUses",
	"liveSessionLogins",
	"organizationSecurity",
	"instanceRoot",
];

// Tables this release adds. A rollback accepts extra tables and rejects a
// new field on a table 0.1.6 already knows, so these documents are skipped.
// Convex validates only the tables a schema declares: deploying a schema
// without a table that holds documents succeeds and leaves them alone
// (checked against a local backend for 0.1.11).
const ADDED_SINCE_PREVIOUS = [
	"adminResetLinks",
	"apiKeySandboxAccess",
	"composeDeployCaptures",
	"composeDeployedFiles",
	"composeFileHashes",
	"composeSharedNameGrants",
	"favorites",
	"jobLogSizes",
	"liveSessionKeys",
	"oauthAuthRequests",
	"oauthClients",
	"oauthCodes",
	"oauthGrants",
	"oauthTokens",
	"panelUpdates",
	"serviceAuthors",
	"serviceRuntimeSettings",
	"updateNotices",
	...SECURITY_TABLES,
];

const rejectedByPrevious = async (stored: Stored[]) => {
	const old = previous();
	const rejected: string[] = [];
	for (const { table, doc } of stored) {
		if (ADDED_SINCE_PREVIOUS.includes(table)) continue;
		try {
			await old.run((ctx) => ctx.db.insert(table as never, doc as never));
		} catch (error) {
			rejected.push(
				`${table} ${JSON.stringify(doc).slice(0, 200)}: ${String(error).split("\n")[0]}`,
			);
		}
	}
	return rejected;
};

const COMPOSE = "services:\n  web:\n    image: nginx:alpine\n";

// The compose jobs an instance administrator and a member queue, and the
// rows they leave, through the same mutations the panel calls.
const composeScenario = async () => {
	const t = setup();
	await addMember(t, "org1", "admin", "admin");
	await addMember(t, "org1", "bob", "member");
	const admin = asUser(t, "admin");
	const { environmentId } = await admin.mutation(api.projects.create, {
		organizationId: "org1",
		name: "Shop",
	});
	const createCompose = (name: string) =>
		admin.mutation(api.compose.crud.create, {
			environmentId,
			name,
			composeFile: COMPOSE,
		});
	const composeId = await createCompose("Stack");
	await grantMember(t, "org1", "bob", { services: [composeId] });
	await admin.mutation(api.compose.deploy.deploy, { composeId });
	const agent = asAgent(t, await addAgent(t));
	await agent.mutation(api.agent.hello, {
		version: "0.1.7",
		capabilities: ["compose.deploy", "compose.snapshots"],
	});
	// The agent picks the deploy up and finishes it.
	const claim = await agent.mutation(api.agent.claimNext, {});
	await agent.query(api.compose.agent.getContext, {
		jobId: claim?.jobId as Id<"jobs">,
		leaseId: claim?.leaseId as string,
	});
	await t.run((ctx) => ctx.db.patch("compose", composeId, { status: "done" }));
	await admin.mutation(api.compose.deploy.start, { composeId });
	await asUser(t, "bob").mutation(api.compose.deploy.start, { composeId });
	await admin.mutation(api.compose.deploy.stop, { composeId });
	await admin.mutation(api.compose.deploy.redeploy, { composeId });
	const git = await admin.mutation(api.compose.crud.create, {
		environmentId,
		name: "Git",
		composeFile: COMPOSE,
	});
	await admin.mutation(api.compose.crud.remove, {
		composeId: git,
		deleteVolumes: false,
	});
	await admin.mutation(api.compose.crud.remove, {
		composeId,
		deleteVolumes: true,
	});
	return t;
};

describe("what this release stores, 0.1.6 still accepts", () => {
	test("compose jobs and rows: deploy, start (admin and member), stop, redeploy, removals", async () => {
		const t = await composeScenario();
		const stored = await storedDocuments(t);
		const kinds = stored
			.filter(({ table }) => table === "jobs")
			.map(({ doc }) => (doc.spec as { kind: string }).kind);
		expect(new Set(kinds)).toEqual(
			new Set([
				"compose.deploy",
				"compose.start",
				"compose.stop",
				"compose.redeploy",
				"compose.remove",
			]),
		);
		expect(await rejectedByPrevious(stored)).toEqual([]);
	});

	test("database and volume backups: tagged runs, retention settings, restore", async () => {
		const t = setup();
		await addMember(t, "org1", "admin", "admin");
		const admin = asUser(t, "admin");
		const { environmentId } = await admin.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Shop",
		});
		const databaseId = await admin.action(api.databases.databases.create, {
			environmentId,
			engine: "postgres",
			name: "Main DB",
			databaseName: "shop",
			databaseUser: "shop",
			databasePassword: "pgpass",
		});
		const destinationId = await admin.action(
			api.databases.destinations.create,
			{
				organizationId: "org1",
				name: "minio",
				provider: "Minio",
				accessKey: "minio-access",
				secretAccessKey: "minio-secret",
				bucket: "backups",
				region: "us-east-1",
				endpoint: "http://10.0.0.5:9000",
				additionalFlags: [],
			},
		);
		const backupId = await admin.mutation(api.databases.backups.create, {
			owner: { kind: "database", id: databaseId },
			databaseType: "postgres",
			database: "shop",
			destinationId,
			cronExpression: "0 9 * * *",
			enabled: true,
			prefix: "daily",
			customName: "nightly",
			keepLatestCount: 3,
		});
		const volumeBackupId = await admin.mutation(
			api.databases.volumeBackups.create,
			{
				name: "data",
				volumeName: "pg-data",
				prefix: "vol",
				turnOff: false,
				cronExpression: "0 1 * * *",
				enabled: true,
				keepLatestCount: 2,
				destinationId,
				owner: { kind: "database", id: databaseId },
			},
		);
		const agent = asAgent(t, await addAgent(t));
		// Runs every queued job of `kind` to completion the way the agent does.
		const runAll = async (
			kind: string,
			work: (lease: { jobId: Id<"jobs">; leaseId: string }) => Promise<void>,
		) => {
			for (;;) {
				const claim = await agent.mutation(api.agent.claimNext, {});
				if (!claim) return;
				const lease = {
					jobId: claim.jobId as Id<"jobs">,
					leaseId: claim.leaseId,
				};
				if (claim.spec.kind === kind) await work(lease);
				await agent.mutation(api.agent.complete, {
					...lease,
					result: { kind: "none" },
				});
			}
		};
		await admin.mutation(api.databases.backups.runNow, { backupId });
		await runAll("databases.backupRun", async (lease) => {
			const context = await agent.query(
				api.databases.agent.getBackupContext,
				lease,
			);
			await agent.mutation(api.databases.agent.reportBackup, {
				...lease,
				status: "success",
				file: `${context.folder}nightly-2026-12-02T10-00-00-000Z-${context.fileTag}.sql.gz`,
			});
		});
		await admin.mutation(api.databases.volumeBackups.runNow, {
			volumeBackupId,
		});
		await runAll("databases.volumeBackupRun", async (lease) => {
			const context = await agent.query(
				api.databases.agent.getVolumeBackupContext,
				lease,
			);
			await agent.mutation(api.databases.agent.reportVolumeBackup, {
				...lease,
				status: "success",
				file: `${context.folder}pg-data-2026-12-02T10-00-00-000Z-${context.fileTag}.tar`,
				backupSize: "1.00 MB",
			});
		});
		await admin.mutation(api.databases.backups.listFiles, { backupId });
		await admin.mutation(api.databases.volumeBackups.listFiles, {
			volumeBackupId,
		});
		await admin.mutation(api.databases.backups.restore, {
			owner: { kind: "database", id: databaseId },
			backupId,
			destinationId,
			backupFile: `${(await t.run((ctx) => ctx.db.get("databases", databaseId)))?.appName}/daily/nightly-2026-12-02T10-00-00-000Z-abc1234.sql.gz`,
			databaseName: "shop",
			databaseType: "postgres",
		});

		const stored = await storedDocuments(t);
		const kinds = new Set(
			stored
				.filter(({ table }) => table === "jobs")
				.map(({ doc }) => (doc.spec as { kind: string }).kind),
		);
		for (const kind of [
			"databases.backupRun",
			"databases.volumeBackupRun",
			"databases.restore",
		]) {
			expect(kinds).toContain(kind);
		}
		expect(stored.some(({ table }) => table === "databaseBackups")).toBe(true);
		expect(stored.some(({ table }) => table === "volumeBackups")).toBe(true);
		expect(await rejectedByPrevious(stored)).toEqual([]);
	});

	test("a compose deploy and Start that log in to the organization's saved registry", async () => {
		const t = setup();
		await addMember(t, "org1", "admin", "admin");
		const admin = asUser(t, "admin");
		await admin.action(api.sources.registries.create, {
			organizationId: "org1",
			registryName: "Private",
			registryUrl: "registry.example.com",
			username: "deployer",
			password: "registry-token",
		});
		const { environmentId } = await admin.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Shop",
		});
		const composeId = await admin.mutation(api.compose.crud.create, {
			environmentId,
			name: "Private",
			composeFile:
				"services:\n  web:\n    image: registry.example.com/shop/web:1\n",
		});
		const agent = asAgent(t, await addAgent(t));
		await agent.mutation(api.agent.hello, {
			version: "0.1.11",
			capabilities: ["compose.deploy", "compose.snapshots"],
		});
		const runCompose = async () => {
			for (;;) {
				const claim = await agent.mutation(api.agent.claimNext, {});
				if (!claim) throw new Error("no compose job");
				const lease = {
					jobId: claim.jobId as Id<"jobs">,
					leaseId: claim.leaseId,
				};
				if (!claim.spec.kind.startsWith("compose.")) {
					await agent.mutation(api.agent.complete, {
						...lease,
						result: { kind: "none" },
					});
					continue;
				}
				const context = await agent.query(api.compose.agent.getContext, lease);
				await agent.mutation(api.compose.agent.report, {
					...lease,
					status: "done",
					services: ["web"],
				});
				await agent.mutation(api.agent.complete, {
					...lease,
					result: { kind: "none" },
				});
				return context;
			}
		};
		await admin.mutation(api.compose.deploy.deploy, { composeId });
		const deployContext = await runCompose();
		expect(deployContext?.registries).toEqual([
			{
				registryName: "Private",
				registryUrl: "registry.example.com",
				username: "deployer",
				password: "registry-token",
			},
		]);
		await admin.mutation(api.compose.deploy.start, { composeId });
		expect((await runCompose())?.registries).toHaveLength(1);

		const stored = await storedDocuments(t);
		expect(stored.some(({ table }) => table === "registries")).toBe(true);
		const jobs = stored.filter(({ table }) => table === "jobs");
		expect(jobs.map(({ doc }) => (doc.spec as { kind: string }).kind)).toEqual(
			expect.arrayContaining(["compose.deploy", "compose.start"]),
		);
		// The credentials reach the agent only through the lease query: no
		// stored document carries them in clear.
		expect(JSON.stringify(stored)).not.toContain("registry-token");
		expect(await rejectedByPrevious(stored)).toEqual([]);
	});

	test("with step-up on and the audit log written: the existing tables stay 0.1.6-shaped", async () => {
		const t = await composeScenario();
		const { _id: ownerId } = (await t.mutation(
			components.betterAuth.adapter.create,
			{
				input: {
					model: "user",
					data: {
						name: "Owner",
						email: "owner@example.test",
						emailVerified: true,
						createdAt: Date.now(),
						updatedAt: Date.now(),
					},
				},
			} as never,
		)) as { _id: string };
		await addMember(t, "org1", ownerId, "owner");
		// The instance administrator's organization is pinned as the root by
		// the first write that needs it.
		await bootstrapAdmin(t, ownerId, "owner@example.test");
		await t.run((ctx) => getRootOrganizationId(ctx));
		const { _id: sessionId } = (await t.mutation(
			components.betterAuth.adapter.create,
			{
				input: {
					model: "session",
					data: {
						token: "browser-session-token",
						userId: ownerId,
						expiresAt: Date.now() + 60 * 60 * 1000,
						createdAt: Date.now(),
						updatedAt: Date.now(),
					},
				},
			} as never,
		)) as { _id: string };
		const owner = t.withIdentity({
			subject: ownerId,
			issuer: SITE_URL,
			sessionId,
		});
		await t.mutation(internal.stepUp.grant, {
			sessionId,
			userId: ownerId,
			organizationId: "org1",
			method: "password",
		});
		await t.mutation(internal.stepUp.claimTotpCode, {
			userId: ownerId,
			codeHash: "a-hash",
		});
		await t.mutation(internal.stepUp.recordSignIn, {
			sessionId,
			userId: ownerId,
			method: "password",
		});
		await owner.mutation(api.security.setRequireStepUp, {
			organizationId: "org1",
			enabled: true,
		});
		const { projectId } = await owner.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Audited",
		});
		await owner.action(api.projects.setEnv, {
			projectId,
			env: "A=1",
		});
		const { apiKeyId } = await owner.action(api.platform.apiKeys.create, {
			organizationId: "org1",
			name: "ci",
		});
		await owner.mutation(api.platform.apiKeys.revoke, { apiKeyId });
		const serverId = await addServer(t, "org1", "10.0.0.9");
		await owner.action(api.live.sessions.open, {
			request: { kind: "hostTerminal", organizationId: "org1", serverId },
		});
		await owner.mutation(api.servers.remove, { serverId });
		await owner.mutation(api.projects.remove, { projectId });
		const stored = await storedDocuments(t);
		// Every security table holds a row (the agent's hello also writes
		// panelUpdates).
		const added = stored.filter(({ table }) => SECURITY_TABLES.includes(table));
		expect(new Set(added.map(({ table }) => table))).toEqual(
			new Set(SECURITY_TABLES),
		);
		expect(await rejectedByPrevious(stored)).toEqual([]);
	});

	test("the check bites: fields 0.1.6 does not know are rejected", async () => {
		const t = await composeScenario();
		const stored = await storedDocuments(t);
		const start = stored.find(
			({ table, doc }) =>
				table === "jobs" &&
				(doc.spec as { kind: string }).kind === "compose.start",
		);
		const remove = stored.find(
			({ table, doc }) =>
				table === "jobs" &&
				(doc.spec as { kind: string }).kind === "compose.remove",
		);
		expect(start && remove).toBeTruthy();
		const rejected = await rejectedByPrevious([
			{
				table: "jobs",
				doc: {
					...start?.doc,
					spec: { ...(start?.doc.spec as object), trusted: true },
				},
			},
			{
				table: "jobs",
				doc: {
					...remove?.doc,
					spec: { ...(remove?.doc.spec as object), sourceType: "git" },
				},
			},
		]);
		expect(rejected).toHaveLength(2);
	});

	test("tables added since 0.1.6 are exactly the listed ones", () => {
		expect(
			Object.keys(schema.tables)
				.filter((table) => !(table in previousSchema.tables))
				.sort(),
		).toEqual([...ADDED_SINCE_PREVIOUS].sort());
	});

	test("an update check stores its result in the new tables, and every older row still validates", async () => {
		const t = setup();
		const account = async (email: string) =>
			(
				(await t.mutation(components.betterAuth.adapter.create, {
					input: {
						model: "user",
						data: {
							name: email,
							email,
							emailVerified: true,
							createdAt: Date.now() - 60_000,
							updatedAt: Date.now() - 60_000,
						},
					} as never,
				})) as { _id: string }
			)._id;
		const aliceId = await account("alice@example.test");
		const malloryId = await account("mallory@example.test");
		await addMember(t, "org1", aliceId, "owner");
		await addMember(t, "org1", malloryId, "member");
		const alice = asUser(t, aliceId);
		expect((await alice.query(api.updates.view, {})).update?.autoCheck).toBe(
			true,
		);
		await alice.mutation(api.updates.setAutoCheck, { enabled: false });
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();
		await alice.mutation(api.updates.setAutoCheck, { enabled: true });
		const queued = await t.mutation(internal.updates.enqueueAutomatic, {});
		expect(queued).toBeTruthy();
		expect(await t.mutation(internal.updates.enqueueAutomatic, {})).toBeNull();

		const agent = asAgent(t, await addAgent(t));
		await agent.mutation(api.agent.hello, {
			version: "0.1.9",
			capabilities: [],
		});
		// An update: the "Updated to" notice records the change.
		await agent.mutation(api.agent.hello, {
			version: "0.1.10",
			capabilities: [],
		});
		const claim = await agent.mutation(api.agent.claimNext, {});
		if (!claim) throw new Error("expected a claim");
		await agent.mutation(api.updates.record, {
			jobId: claim.jobId,
			leaseId: claim.leaseId,
			currentVersion: "0.1.10",
			releaseTag: "latest",
			latestVersion: "0.1.11",
			updateAvailable: true,
			releaseNotes:
				"## 0.1.11 - 2026-12-03\n\n### Added\n\n- Notes for the next release.\n",
		});
		// A later failed check keeps the versions and notes beside its error.
		await agent.mutation(api.updates.record, {
			jobId: claim.jobId,
			leaseId: claim.leaseId,
			error: "ghcr.io did not answer within 15 s",
		});
		await agent.mutation(api.infra.agent.reportOpResult, {
			jobId: claim.jobId,
			leaseId: claim.leaseId,
			result: JSON.stringify({
				currentVersion: "0.1.10",
				releaseTag: "latest",
				latestVersion: "0.1.11",
				updateAvailable: true,
			}),
		});
		await agent.mutation(api.agent.complete, {
			jobId: claim.jobId,
			leaseId: claim.leaseId,
			result: { kind: "none" },
		});

		const admin = await alice.query(api.updates.view, {});
		expect(admin.update?.latestVersion).toBe("0.1.11");
		expect(admin.update?.releaseNotes).toContain("Notes for the next release");
		expect(admin.showNotice).toBe(true);
		const member = await asUser(t, malloryId).query(api.updates.view, {});
		expect(member.update).toBeNull();
		expect(member.showNotice).toBe(true);
		await alice.mutation(api.updates.dismissNotice, {});
		expect((await alice.query(api.updates.view, {})).showNotice).toBe(false);
		const update = await alice.mutation(api.infra.panel.runAction, {
			action: { type: "update" },
		});
		expect((await alice.query(api.infra.panel.lastUpdate, {}))?.jobId).toBe(
			update,
		);

		const stored = await storedDocuments(t);
		// Every field of the two new tables is exercised above.
		const fieldsOf = (table: "panelUpdates" | "updateNotices") =>
			Object.keys(
				(
					schema.tables[table].validator as unknown as {
						fields: Record<string, unknown>;
					}
				).fields,
			).sort();
		for (const table of ["panelUpdates", "updateNotices"] as const) {
			const doc = stored.find((row) => row.table === table)?.doc ?? {};
			expect(Object.keys(doc).sort()).toEqual(fieldsOf(table));
		}
		expect(stored.some(({ table }) => table === "panelUpdates")).toBe(true);
		expect(stored.some(({ table }) => table === "updateNotices")).toBe(true);
		const op = stored.find(({ table }) => table === "infraOps");
		expect(op?.doc.result).toBeTypeOf("string");
		expect(Object.keys(JSON.parse(op?.doc.result as string)).sort()).toEqual([
			"currentVersion",
			"latestVersion",
			"releaseTag",
			"updateAvailable",
		]);
		const job = stored.find(
			({ table, doc }) =>
				table === "jobs" &&
				(doc.spec as { kind: string }).kind === "infra.panelAction",
		);
		expect(job?.doc.spec).toEqual({
			kind: "infra.panelAction",
			action: { type: "checkUpdate" },
		});
		expect(await rejectedByPrevious(stored)).toEqual([]);
	});

	test("shared memory and the log driver stay off the 0.1.6 tables", async () => {
		const t = setup();
		await addMember(t, "org1", "alice", "owner");
		const alice = asUser(t, "alice");
		const { environmentId } = await alice.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Shop",
		});
		const serverId = await t.run((ctx) =>
			ctx.db.insert("servers", {
				organizationId: "org1",
				name: "edge",
				ipAddress: "10.0.0.9",
				port: 22,
				username: "root",
				serverType: "deploy",
				buildsConcurrency: 1,
				enableDockerCleanup: false,
			}),
		);
		const applicationId = await alice.mutation(
			api.applications.applications.create,
			{ environmentId, name: "Web", serverId },
		);
		const databaseId = await alice.action(api.databases.databases.create, {
			environmentId,
			name: "DB",
			engine: "postgres",
			serverId,
		});
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId,
			shmSize: "256m",
			logDriverSwarm: {
				Name: "json-file",
				Options: [{ key: "max-size", value: "10m" }],
			},
		});
		await alice.mutation(api.databases.databases.updateServiceSettings, {
			databaseId,
			shmSize: "1g",
			logDriverSwarm: { Name: "local" },
		});
		const stored = await storedDocuments(t);
		const known = stored.filter(({ table }) => table in previousSchema.tables);
		expect(await rejectedByPrevious(known)).toEqual([]);
		const runtime = stored.filter(
			({ table }) => table === "serviceRuntimeSettings",
		);
		expect(runtime.map(({ doc }) => doc.serviceKind).sort()).toEqual([
			"application",
			"database",
		]);
		for (const { table, doc } of stored) {
			if (
				table !== "applications" &&
				table !== "databases" &&
				table !== "jobs"
			) {
				continue;
			}
			expect(doc).not.toHaveProperty("shmSize");
			expect(doc).not.toHaveProperty("logDriverSwarm");
			if (table === "jobs") {
				expect(JSON.stringify(doc.spec)).not.toContain("shmSize");
				expect(JSON.stringify(doc.spec)).not.toContain("logDriverSwarm");
			}
		}
	});
});
