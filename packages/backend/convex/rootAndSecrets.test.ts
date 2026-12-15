import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
	addAccount,
	asSession,
	authFetch,
	authSetup,
	type Session,
	signIn,
	stepUpWithPassword,
} from "./authTest.setup";
import { destinationPublicOnly } from "./databases/lib";
import { getRootOrganizationId } from "./infra/access";
import { STEP_UP_REQUIRED } from "./lib/stepUp";
import { setHostResolverForTests } from "./platform/lib/fetch";
import { addAgent, addServer, asAgent, type TestConvex } from "./test.setup";

// A stolen browser session of the instance administrator, gone stale (no
// sign-in or step-up in the last 5 minutes), with "Confirm identity for
// dangerous actions" on in the root organization. Ported from the fifth
// security review's proofs of concept: the Swarm join token, moving the
// root organization, a password reset through another organization and a
// project export with write-only secrets. Then the root organization's pin,
// backup destination endpoints and new servers.

const network: string[] = [];
beforeEach(() => {
	vi.useFakeTimers();
	network.length = 0;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		const url = String(input instanceof Request ? input.url : input);
		network.push(url);
		throw new Error(`unexpected network call to ${url}`);
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const SIX_MINUTES = 6 * 60 * 1000;

const stepUpRefusal = expect.objectContaining({
	data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
});

const createOrg = async (t: TestConvex, cookie: string, name: string) => {
	const response = await authFetch(t, "/organization/create", {
		body: { name, slug: name.toLowerCase() },
		cookie,
	});
	expect(response.status).toBe(200);
	return ((await response.json()) as { id: string }).id;
};

// A Better Auth member row and the app's mirror (what accepting an
// invitation leaves; the adapter called directly runs no trigger).
const join = async (
	t: TestConvex,
	organizationId: string,
	userId: string,
	role: "owner" | "admin" | "member",
) => {
	const member = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "member",
			data: { organizationId, userId, role, createdAt: Date.now() },
		},
	} as never)) as { _id: string };
	await t.run((ctx) =>
		ctx.db.insert("memberships", {
			memberId: member._id,
			organizationId,
			userId,
			role,
		}),
	);
	return member;
};

const turnOn = (t: TestConvex, organizationId: string) =>
	t.run((ctx) =>
		ctx.db.insert("organizationSecurity", {
			organizationId,
			requireStepUp: true,
		}),
	);

// The instance administrator signs up through the setup link and creates
// the panel's organization (the root).
const instance = async () => {
	const { t, adminId } = await authSetup("admin@example.test");
	const admin = await signIn(t, "admin@example.test");
	const rootId = await createOrg(t, admin.cookie, "Panel");
	return { t, adminId, admin, rootId };
};

// The session goes stale and the root organization turns the setting on.
const goStale = async (t: TestConvex, rootId: string) => {
	vi.setSystemTime(Date.now() + SIX_MINUTES);
	await turnOn(t, rootId);
};

const rootOf = (t: TestConvex) => t.run((ctx) => getRootOrganizationId(ctx));

const pinned = (t: TestConvex) =>
	t.run(async (ctx) => (await ctx.db.query("instanceRoot").collect()).length);

const jobs = (t: TestConvex) =>
	t.run(async (ctx) => (await ctx.db.query("jobs").collect()).length);

describe("Docker results that carry secrets", () => {
	test("the Swarm join tokens and secret-bearing inspects ask; harmless reads don't", async () => {
		const { t, admin, rootId } = await instance();
		await goStale(t, rootId);
		const attacker = asSession(t, admin);
		for (const action of [
			{ type: "clusterJoinInfo" as const },
			{ type: "containerInspect" as const, containerId: "panara-cloud-web" },
			{ type: "imageInspect" as const, imageRef: "ghcr.io/acme/web:1" },
			{ type: "volumeInspect" as const, name: "panara-cloud-convex-data" },
		]) {
			await expect(
				attacker.mutation(api.infra.docker.run, { action }),
			).rejects.toThrow(stepUpRefusal);
		}
		expect(await jobs(t)).toBe(0);
		for (const action of [
			{ type: "networkInspect" as const, name: "example-network" },
			{ type: "nodeInspect" as const, nodeId: "node1" },
			{ type: "containerList" as const, appName: "web" },
		]) {
			await attacker.mutation(api.infra.docker.run, { action });
		}
		// Checking for a panel update only reads; reloading the panel asks.
		await attacker.mutation(api.infra.panel.runAction, {
			action: { type: "checkUpdate" },
		});
		await expect(
			attacker.mutation(api.infra.panel.runAction, {
				action: { type: "reload" },
			}),
		).rejects.toThrow(stepUpRefusal);
	});

	test("on a server of the organization the join token asks too; after a step-up it is queued and audited", async () => {
		const { t, admin, rootId } = await instance();
		const serverId = await addServer(t, rootId, "203.0.113.20");
		await goStale(t, rootId);
		const attacker = asSession(t, admin);
		await expect(
			attacker.mutation(api.infra.docker.run, {
				serverId,
				action: { type: "clusterJoinInfo" },
			}),
		).rejects.toThrow(stepUpRefusal);
		expect((await stepUpWithPassword(t, admin, rootId)).status).toBe(200);
		await attacker.mutation(api.infra.docker.run, {
			action: { type: "clusterJoinInfo" },
		});
		const events = await t.run(async (ctx) =>
			(await ctx.db.query("auditEvents").collect()).filter(
				(row) => row.action === "instance.update",
			),
		);
		expect(events.map((row) => row.details)).toContainEqual({
			what: "docker clusterJoinInfo",
		});
	});
});

describe("the root organization is pinned", () => {
	const withCoOwner = async () => {
		const setup = await instance();
		const coOwnerId = await addAccount(setup.t, "co@example.test", "Co");
		await join(setup.t, setup.rootId, coOwnerId, "owner");
		const coOwner = await signIn(setup.t, "co@example.test");
		return { ...setup, coOwnerId, coOwner };
	};

	const refusedAsRoot = async (response: Response) => {
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ code: "ROOT_ORGANIZATION" });
	};

	test("the instance administrator can't leave it, be removed or demoted, and it can't be deleted, even with a fresh sign-in", async () => {
		const { t, admin, rootId, coOwner } = await withCoOwner();
		await refusedAsRoot(
			await authFetch(t, "/organization/leave", {
				body: { organizationId: rootId },
				cookie: admin.cookie,
			}),
		);
		await refusedAsRoot(
			await authFetch(t, "/organization/remove-member", {
				body: { memberIdOrEmail: "admin@example.test", organizationId: rootId },
				cookie: coOwner.cookie,
			}),
		);
		const adminMember = await t.run(async (ctx) =>
			ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", rootId).eq("userId", admin.userId),
				)
				.unique(),
		);
		await refusedAsRoot(
			await authFetch(t, "/organization/remove-member", {
				body: {
					memberIdOrEmail: adminMember?.memberId,
					organizationId: rootId,
				},
				cookie: coOwner.cookie,
			}),
		);
		await refusedAsRoot(
			await authFetch(t, "/organization/update-member-role", {
				body: {
					memberId: adminMember?.memberId,
					role: "member",
					organizationId: rootId,
				},
				cookie: coOwner.cookie,
			}),
		);
		await refusedAsRoot(
			await authFetch(t, "/organization/delete", {
				body: { organizationId: rootId },
				cookie: admin.cookie,
			}),
		);
		expect(await rootOf(t)).toBe(rootId);
		// The co-owner may still leave.
		expect(
			(
				await authFetch(t, "/organization/leave", {
					body: { organizationId: rootId },
					cookie: coOwner.cookie,
				})
			).status,
		).toBe(200);
	});

	test("the member and organization triggers refuse the same writes, whatever calls them", async () => {
		const { t, adminId, rootId } = await instance();
		const member = await t.run(async (ctx) =>
			ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", rootId).eq("userId", adminId),
				)
				.unique(),
		);
		await expect(
			t.mutation(internal.auth.onDelete, {
				model: "member",
				doc: {
					_id: member?.memberId,
					organizationId: rootId,
					userId: adminId,
					role: "owner",
				},
			}),
		).rejects.toThrow(/stays an owner or admin/);
		await expect(
			t.mutation(internal.auth.onUpdate, {
				model: "member",
				oldDoc: {
					_id: member?.memberId,
					organizationId: rootId,
					userId: adminId,
					role: "owner",
				},
				newDoc: {
					_id: member?.memberId,
					organizationId: rootId,
					userId: adminId,
					role: "member",
				},
			}),
		).rejects.toThrow(/stays an owner or admin/);
		await expect(
			t.mutation(internal.auth.onDelete, {
				model: "organization",
				doc: { _id: rootId },
			}),
		).rejects.toThrow(/cannot be deleted/);
	});

	test("a new organization asks under the root organization's setting", async () => {
		const { t, admin, rootId } = await instance();
		await goStale(t, rootId);
		const refused = await authFetch(t, "/organization/create", {
			body: { name: "Mine", slug: "mine" },
			cookie: admin.cookie,
		});
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({
			code: STEP_UP_REQUIRED,
			organizationId: rootId,
		});
		expect((await stepUpWithPassword(t, admin, rootId)).status).toBe(200);
		await createOrg(t, admin.cookie, "Mine");
	});

	test("only the instance administrator creates organizations; nobody else is asked for the root's step-up", async () => {
		const { t, rootId } = await instance();
		const coOwnerId = await addAccount(t, "co@example.test", "Co");
		await join(t, rootId, coOwnerId, "owner");
		const outsiderId = await addAccount(t, "out@example.test", "Out");
		const sessions = [
			await signIn(t, "co@example.test"),
			await signIn(t, "out@example.test"),
		];
		await goStale(t, rootId);
		for (const [i, session] of sessions.entries()) {
			const response = await authFetch(t, "/organization/create", {
				body: { name: "Theirs", slug: `theirs-${i}` },
				cookie: session.cookie,
			});
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION",
			});
		}
		expect(outsiderId).toBeTruthy();
	});

	test("creating or joining other organizations never moves it, and nor does losing the oldest membership", async () => {
		const { t, adminId, admin, rootId } = await instance();
		expect(await pinned(t)).toBe(1);
		const other = await createOrg(t, admin.cookie, "Other");
		const ownerId = await addAccount(t, "owner@example.test", "Owner");
		const { _id: third } = await t.mutation(
			components.betterAuth.adapter.create,
			{
				input: {
					model: "organization",
					data: { name: "Third", slug: "third", createdAt: Date.now() },
				},
			} as never,
		);
		await join(t, third, ownerId, "owner");
		await join(t, third, adminId, "member");
		expect(await rootOf(t)).toBe(rootId);
		// Even with the mirror of the root membership gone (it can only go
		// through the triggers above, which refuse), the pin holds.
		await t.run(async (ctx) => {
			const row = await ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", rootId).eq("userId", adminId),
				)
				.unique();
			if (row) await ctx.db.delete("memberships", row._id);
		});
		expect(await rootOf(t)).toBe(rootId);
		expect(await rootOf(t)).not.toBe(other);
	});

	test("an instance from before the pin keeps its root: the first write pins the current one", async () => {
		const { t, adminId, admin, rootId } = await instance();
		await t.run(async (ctx) => {
			for (const row of await ctx.db.query("instanceRoot").collect()) {
				await ctx.db.delete("instanceRoot", row._id);
			}
		});
		// A read computes it but can't pin it.
		await asSession(t, admin).query(api.infra.panel.lastUpdate, {});
		expect(await pinned(t)).toBe(0);
		// Any write that needs the root pins it: here a harmless read job.
		await asSession(t, admin).mutation(api.infra.docker.run, {
			action: { type: "nodeInspect", nodeId: "node1" },
		});
		expect(await pinned(t)).toBe(1);
		expect(await rootOf(t)).toBe(rootId);
		await t.run(async (ctx) => {
			const row = await ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", rootId).eq("userId", adminId),
				)
				.unique();
			if (row) await ctx.db.delete("memberships", row._id);
		});
		expect(await rootOf(t)).toBe(rootId);
	});

	test("a pin whose organization no longer exists is recomputed", async () => {
		const { t, adminId, admin, rootId } = await instance();
		const other = await createOrg(t, admin.cookie, "Other");
		expect(await rootOf(t)).toBe(rootId);
		// Rolled back to 0.1.10, which had no guard: the root was deleted.
		await t.mutation(components.betterAuth.adapter.deleteOne, {
			input: {
				model: "organization",
				where: [{ field: "_id", value: rootId }],
			},
		} as never);
		await t.run(async (ctx) => {
			for (const row of await ctx.db
				.query("memberships")
				.withIndex("by_organizationId_and_userId", (q) =>
					q.eq("organizationId", rootId),
				)
				.collect()) {
				await ctx.db.delete("memberships", row._id);
			}
		});
		// A read skips the dead pin; the next write replaces it.
		await asSession(t, admin).query(api.infra.panel.lastUpdate, {});
		expect(await rootOf(t)).toBe(other);
		const pins = await t.run((ctx) => ctx.db.query("instanceRoot").collect());
		expect(pins.map((pin) => pin.organizationId)).toEqual([other]);
		expect(adminId).toBeTruthy();
	});

	test("transferring the instance administrator needs an owner or admin of the root; the root stays", async () => {
		const { t, admin, rootId } = await instance();
		const customer = await createOrg(t, admin.cookie, "Customer");
		const ownerId = await addAccount(t, "owner@example.test", "Owner");
		await join(t, customer, ownerId, "owner");
		const memberId = await addAccount(t, "member@example.test", "Member");
		await join(t, rootId, memberId, "member");
		for (const email of ["owner@example.test", "member@example.test"]) {
			await expect(
				t.mutation(internal.security.transferInstanceAdmin, { email }),
			).rejects.toThrow(/must be an owner or admin/);
		}
		const opsId = await addAccount(t, "ops@example.test", "Ops");
		await join(t, rootId, opsId, "admin");
		await t.mutation(internal.security.transferInstanceAdmin, {
			email: "OPS@example.test",
		});
		expect(
			await t.query(components.betterAuth.policy.instanceAdminUserId, {}),
		).toBe(opsId);
		expect(await rootOf(t)).toBe(rootId);
	});

	test("exploit: create an organization and leave the root, then write as instance administrator", async () => {
		const { t, admin, rootId, coOwner } = await withCoOwner();
		void coOwner;
		await goStale(t, rootId);
		const attacker = asSession(t, admin);
		expect(
			(
				await authFetch(t, "/organization/create", {
					body: { name: "Mine", slug: "mine" },
					cookie: admin.cookie,
				})
			).status,
		).toBe(403);
		await refusedAsRoot(
			await authFetch(t, "/organization/leave", {
				body: { organizationId: rootId },
				cookie: admin.cookie,
			}),
		);
		await expect(
			attacker.mutation(api.infra.docker.run, {
				action: { type: "traefikRestart" },
			}),
		).rejects.toThrow(stepUpRefusal);
		expect(await jobs(t)).toBe(0);
	});
});

describe("account-wide changes through another organization", () => {
	const scenario = async () => {
		const { t, admin, rootId } = await instance();
		const customer = await createOrg(t, admin.cookie, "Customer");
		const opsId = await addAccount(t, "ops@example.test", "Ops");
		await join(t, rootId, opsId, "admin");
		await join(t, customer, opsId, "member");
		await goStale(t, rootId);
		return { t, admin, rootId, customer, opsId };
	};

	test("exploit: a reset link for a root admin through a customer organization is refused", async () => {
		const { t, admin, customer, opsId } = await scenario();
		const attacker = asSession(t, admin);
		const tokens = () =>
			t.run(async (ctx) =>
				ctx.runQuery(components.betterAuth.adapter.findMany, {
					model: "verification",
					paginationOpts: { numItems: 100, cursor: null },
				} as never),
			);
		const before = JSON.stringify(await tokens());
		await expect(
			attacker.action(api.users.passwordResetLink, {
				organizationId: customer,
				userId: opsId,
			}),
		).rejects.toThrow(
			expect.objectContaining({
				data: expect.objectContaining({
					code: STEP_UP_REQUIRED,
					organizationId: "account",
				}),
			}),
		);
		await expect(
			attacker.mutation(api.users.setDeactivated, {
				organizationId: customer,
				userId: opsId,
				deactivated: true,
			}),
		).rejects.toThrow(stepUpRefusal);
		expect(JSON.stringify(await tokens())).toBe(before);
	});

	test("after the caller confirms it's them, the link is made", async () => {
		const { t, admin, customer, opsId } = await scenario();
		expect((await stepUpWithPassword(t, admin, customer)).status).toBe(200);
		const { url } = await asSession(t, admin).action(
			api.users.passwordResetLink,
			{ organizationId: customer, userId: opsId },
		);
		expect(url).toMatch(/reset-password\?token=/);
	});
});

describe("project exports", () => {
	const REGISTRY_PASSWORD = "ghp_registry_push_token_NEVER_SHOWN";

	test("a passphrase export (with write-only secrets) asks and is audited; a plain one doesn't ask", async () => {
		const { t, admin, rootId } = await instance();
		const owner = asSession(t, admin);
		const { projectId, environmentId } = await owner.mutation(
			api.projects.create,
			{ organizationId: rootId, name: "Panel apps" },
		);
		const applicationId = await owner.mutation(
			api.applications.applications.create,
			{ environmentId, name: "Web", appName: "web" },
		);
		await owner.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "ghcr.io/acme/web:latest",
			registryUrl: "ghcr.io",
			username: "acme-bot",
			password: REGISTRY_PASSWORD,
		});
		await goStale(t, rootId);
		const exports = () =>
			t.run(
				async (ctx) => (await ctx.db.query("projectExports").collect()).length,
			);
		await expect(
			owner.action(api.platform.projectTransferNode.exportProject, {
				projectId,
				passphrase: "attacker-passphrase-123",
			}),
		).rejects.toThrow(stepUpRefusal);
		expect(await exports()).toBe(0);
		const plain = await owner.action(
			api.platform.projectTransferNode.exportProject,
			{ projectId },
		);
		const text = await t.run(async (ctx) => {
			const row = await ctx.db.get("projectExports", plain.exportId);
			return (await ctx.storage.get(row?.storageId as Id<"_storage">))?.text();
		});
		expect(text).not.toContain(REGISTRY_PASSWORD);
		expect((await stepUpWithPassword(t, admin, rootId)).status).toBe(200);
		await owner.action(api.platform.projectTransferNode.exportProject, {
			projectId,
			passphrase: "a-long-enough-passphrase",
		});
		const audited = await t.run(async (ctx) =>
			(await ctx.db.query("auditEvents").collect()).filter(
				(row) => row.action === "project.export",
			),
		);
		expect(audited).toMatchObject([
			{ organizationId: rootId, targetName: "Panel apps" },
		]);
	});
});

describe("backup destination endpoints", () => {
	const destination = (organizationId: string, endpoint: string) => ({
		organizationId,
		name: "S3",
		accessKey: "access",
		secretAccessKey: "secret",
		bucket: "backups",
		region: "us-east-1",
		endpoint,
		additionalFlags: [],
	});

	const INTERNAL = [
		"http://169.254.169.254",
		"http://127.0.0.1:3210",
		"localhost:9000",
		"http://convex-backend:3210",
		"docker-socket-proxy.internal",
		"http://10.0.0.5:9000",
	];

	const draftOf = (endpoint: string) => {
		const { organizationId: _, ...draft } = destination("", endpoint);
		return draft;
	};

	test("another organization can't save, test or change to an internal endpoint", async () => {
		const { t, admin } = await instance();
		const customer = await createOrg(t, admin.cookie, "Customer");
		const owner = asSession(t, admin);
		const destinationId = await owner.action(
			api.databases.destinations.create,
			destination(customer, "https://s3.example.com"),
		);
		for (const endpoint of INTERNAL) {
			await expect(
				owner.action(
					api.databases.destinations.create,
					destination(customer, endpoint),
				),
			).rejects.toThrow(/private or internal network/);
			await expect(
				owner.action(api.databases.destinations.testConnection, {
					organizationId: customer,
					draft: draftOf(endpoint),
				}),
			).rejects.toThrow(/private or internal network/);
			await expect(
				owner.action(api.databases.destinations.testConnection, {
					organizationId: customer,
					destinationId,
					draft: draftOf(endpoint),
				}),
			).rejects.toThrow(/private or internal network/);
			await expect(
				owner.action(api.databases.destinations.update, {
					destinationId,
					...draftOf(endpoint),
				}),
			).rejects.toThrow(/private or internal network/);
			// The mutation checks too, whoever calls it.
			const { name: _n, secretAccessKey: _s, ...fields } = draftOf(endpoint);
			await expect(
				owner.mutation(internal.databases.destinations.queueTest, {
					organizationId: customer,
					destinationId,
					draft: fields,
				}),
			).rejects.toThrow(/private or internal network/);
		}
		expect(await jobs(t)).toBe(0);
		expect(
			(await t.run((ctx) => ctx.db.get("destinations", destinationId)))
				?.endpoint,
		).toBe("https://s3.example.com");
	});

	test("another organization's bucket can't name a host inside the network, and the accelerate endpoint is the root's", async () => {
		const { t, admin, rootId } = await instance();
		const customer = await createOrg(t, admin.cookie, "Customer");
		const owner = asSession(t, admin);
		// A wildcard name: <a-b-c-d>.nip.io resolves to a.b.c.d.
		setHostResolverForTests(async (host) =>
			host === "10-0-0-5.nip.io"
				? ["10.0.0.5"]
				: host === "backups.minio.example.com"
					? []
					: ["203.0.113.7"],
		);
		try {
			const aws = {
				...destination(customer, "http://nip.io:9000"),
				provider: "AWS",
				bucket: "10-0-0-5",
			};
			await expect(
				owner.action(api.databases.destinations.create, aws),
			).rejects.toThrow(/private or internal network/);
			const { organizationId: _, ...draft } = aws;
			await expect(
				owner.action(api.databases.destinations.testConnection, {
					organizationId: customer,
					draft,
				}),
			).rejects.toThrow(/private or internal network/);
			const destinationId = await owner.action(
				api.databases.destinations.create,
				destination(customer, "https://minio.example.com"),
			);
			await expect(
				owner.action(api.databases.destinations.update, {
					destinationId,
					...draft,
				}),
			).rejects.toThrow(/private or internal network/);
			const accelerate = {
				...destination(customer, "https://s3.example.com"),
				additionalFlags: ["--s3-use-accelerate-endpoint"],
			};
			await expect(
				owner.action(api.databases.destinations.create, accelerate),
			).rejects.toThrow(/only for the Panara Cloud server's organization/);
			await expect(
				owner.action(api.databases.destinations.update, {
					destinationId,
					...draftOf("https://minio.example.com"),
					additionalFlags: ["--s3-use-accelerate-endpoint=true"],
				}),
			).rejects.toThrow(/only for the Panara Cloud server's organization/);
			expect(await jobs(t)).toBe(0);
			// The root organization may use both.
			await owner.action(api.databases.destinations.create, {
				...aws,
				organizationId: rootId,
			});
			await owner.action(api.databases.destinations.create, {
				...accelerate,
				organizationId: rootId,
			});
		} finally {
			setHostResolverForTests(null);
		}
	});

	// A destination saved before this check, pointing inside the panel.
	const savedInternal = async (
		t: TestConvex,
		session: Session,
		organizationId: string,
	) => {
		const destinationId = await asSession(t, session).action(
			api.databases.destinations.create,
			destination(organizationId, "https://s3.example.com"),
		);
		await t.run((ctx) =>
			ctx.db.patch("destinations", destinationId, {
				endpoint: "http://10.0.0.5:9000",
			}),
		);
		return destinationId;
	};

	// The panel host's agent picks up the next job of this kind and reads
	// what it would act on, then finishes it.
	const onPanelHost = async (t: TestConvex, kind: string) => {
		const agent = asAgent(t, await addAgent(t));
		for (let i = 0; i < 20; i++) {
			const next = await agent.mutation(api.agent.claimNext, {});
			if (!next) break;
			const lease = { jobId: next.jobId, leaseId: next.leaseId };
			try {
				if (next.spec.kind === kind) {
					return await agent.query(api.databases.agent.getOpContext, lease);
				}
			} finally {
				await agent.mutation(api.agent.complete, {
					...lease,
					result: { kind: "none" },
				});
			}
		}
		throw new Error(`No ${kind} job queued`);
	};

	const listOnPanelHost = async (
		t: TestConvex,
		session: Session,
		destinationId: Id<"destinations">,
	) => {
		await asSession(t, session).mutation(api.databases.destinations.listFiles, {
			destinationId,
			search: "",
		});
		return onPanelHost(t, "databases.listBackupFiles");
	};

	test("another organization's destination saved before 0.1.11 keeps working on the panel host, and can be renamed", async () => {
		const { t, admin } = await instance();
		const customer = await createOrg(t, admin.cookie, "Customer");
		const destinationId = await savedInternal(t, admin, customer);
		expect(await listOnPanelHost(t, admin, destinationId)).toMatchObject({
			destination: { endpoint: "http://10.0.0.5:9000" },
		});
		const { name: _, ...same } = draftOf("http://10.0.0.5:9000");
		await asSession(t, admin).action(api.databases.destinations.update, {
			destinationId,
			name: "Old MinIO",
			...same,
		});
		// Testing it, saved or with the same endpoint, isn't refused either.
		const owner = asSession(t, admin);
		for (const draft of [undefined, draftOf("http://10.0.0.5:9000")]) {
			await owner.action(api.databases.destinations.testConnection, {
				organizationId: customer,
				destinationId,
				draft,
			});
			expect(await onPanelHost(t, "databases.testDestination")).toMatchObject({
				kind: "testDestination",
				destination: { endpoint: "http://10.0.0.5:9000" },
			});
		}
		expect(
			await t.run((ctx) => ctx.db.get("destinations", destinationId)),
		).toMatchObject({ name: "Old MinIO", endpoint: "http://10.0.0.5:9000" });
	});

	test("on the panel host another organization's destination reaches public addresses only, whatever its name points to later", async () => {
		const { t, admin, rootId } = await instance();
		const customer = await createOrg(t, admin.cookie, "Customer");
		const owner = asSession(t, admin);
		const endpoint = "https://s3.rebind.example.com";
		const saved = await owner.action(
			api.databases.destinations.create,
			destination(customer, endpoint),
		);
		// The name can point anywhere by the time rclone runs; only the agent
		// sees that, so every job tells it what the destination may reach.
		expect(await listOnPanelHost(t, admin, saved)).toMatchObject({
			destination: { endpoint, publicOnly: true },
		});
		for (const test of [
			{ destinationId: saved },
			{ draft: draftOf("https://minio.example.com") },
		]) {
			await owner.action(api.databases.destinations.testConnection, {
				organizationId: customer,
				...test,
			});
			expect(await onPanelHost(t, "databases.testDestination")).toMatchObject({
				destination: { publicOnly: true },
			});
		}
		expect(
			await t.run((ctx) =>
				destinationPublicOnly(
					ctx,
					{ organizationId: customer, partition: "their-own-server" },
					{ endpoint, bucket: "backups", additionalFlags: [] },
				),
			),
		).toBe(false);

		const before011 = await savedInternal(t, admin, customer);
		expect(await listOnPanelHost(t, admin, before011)).toMatchObject({
			destination: { endpoint: "http://10.0.0.5:9000", publicOnly: false },
		});
		process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS = "s3.rebind.example.com";
		try {
			expect(await listOnPanelHost(t, admin, saved)).toMatchObject({
				destination: { publicOnly: false },
			});
		} finally {
			delete process.env.PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS;
		}
		const own = await owner.action(
			api.databases.destinations.create,
			destination(rootId, endpoint),
		);
		expect(await listOnPanelHost(t, admin, own)).toMatchObject({
			destination: { publicOnly: false },
		});
	});

	test("the root organization can save and test an internal endpoint, with a step-up when the setting is on", async () => {
		const { t, admin, rootId } = await instance();
		const owner = asSession(t, admin);
		const lan = await owner.action(
			api.databases.destinations.create,
			destination(rootId, "http://10.0.0.5:9000"),
		);
		await owner.action(api.databases.destinations.testConnection, {
			organizationId: rootId,
			draft: draftOf("minio:9000"),
		});
		expect(await listOnPanelHost(t, admin, lan)).toMatchObject({
			destination: { endpoint: "http://10.0.0.5:9000" },
		});

		await goStale(t, rootId);
		await expect(
			owner.action(
				api.databases.destinations.create,
				destination(rootId, "minio:9000"),
			),
		).rejects.toThrow(stepUpRefusal);
		await expect(
			owner.action(api.databases.destinations.update, {
				destinationId: lan,
				...draftOf("http://127.0.0.1:3210"),
			}),
		).rejects.toThrow(stepUpRefusal);
		await expect(
			owner.action(api.databases.destinations.testConnection, {
				organizationId: rootId,
				draft: draftOf("http://127.0.0.1:3210"),
			}),
		).rejects.toThrow(stepUpRefusal);
		// Testing what's saved doesn't ask.
		await owner.action(api.databases.destinations.testConnection, {
			organizationId: rootId,
			destinationId: lan,
		});

		expect((await stepUpWithPassword(t, admin, rootId)).status).toBe(200);
		await owner.action(
			api.databases.destinations.create,
			destination(rootId, "minio:9000"),
		);
		await owner.action(api.databases.destinations.testConnection, {
			organizationId: rootId,
			draft: draftOf("http://127.0.0.1:3210"),
		});
	});
});

describe("new servers", () => {
	test("adding a server asks: saved credentials could be sent to it", async () => {
		const { t, admin, rootId } = await instance();
		const owner = asSession(t, admin);
		const existing = await addServer(t, rootId, "203.0.113.30");
		const sshKeyId = (await t.run((ctx) => ctx.db.get("servers", existing)))
			?.sshKeyId as Id<"sshKeys">;
		await goStale(t, rootId);
		const server = {
			organizationId: rootId,
			name: "attacker",
			ipAddress: "203.0.113.99",
			port: 22,
			username: "root",
			sshKeyId,
			serverType: "deploy" as const,
		};
		await expect(owner.mutation(api.servers.create, server)).rejects.toThrow(
			stepUpRefusal,
		);
		expect((await stepUpWithPassword(t, admin, rootId)).status).toBe(200);
		await owner.mutation(api.servers.create, server);
	});
});
