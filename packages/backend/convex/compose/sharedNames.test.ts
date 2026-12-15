import { describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { storedSharedNames, takenSharedNames } from "../lib/sharedNames";
import {
	addAgent,
	addMember,
	asAgent,
	asUser,
	setup,
	type TestConvex,
} from "../test.setup";

const STACK = "services:\n  app:\n    image: nginx:alpine\n";

// org1 is the root organization; org2 is a tenant with two servers and two
// projects on the first one: "Billing" (an application, a database and a
// deployed stack with `web`, `db` and `cache`) and "Shop", whose member
// deploys the stack under test.
const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "admin", "admin");
	await addMember(t, "org2", "eve", "owner");
	const eve = asUser(t, "eve");
	const addServer = (name: string) =>
		t.run((ctx) =>
			ctx.db.insert("servers", {
				organizationId: "org2",
				name,
				ipAddress: "10.0.0.5",
				port: 22,
				username: "root",
				serverType: "deploy",
				buildsConcurrency: 1,
				enableDockerCleanup: true,
			}),
		);
	const serverId = await addServer("one");
	const elsewhere = await addServer("two");
	const project = (name: string) =>
		eve.mutation(api.projects.create, { organizationId: "org2", name });
	const billing = await project("Billing");
	const shop = await project("Shop");
	const stack = (
		environmentId: Id<"environments">,
		name: string,
		composeFile = STACK,
		server = serverId,
	) =>
		eve.mutation(api.compose.crud.create, {
			environmentId,
			name,
			composeFile,
			serverId: server,
		});
	const applicationId = await eve.mutation(
		api.applications.applications.create,
		{ environmentId: billing.environmentId, name: "api", serverId },
	);
	const farId = await eve.mutation(api.applications.applications.create, {
		environmentId: billing.environmentId,
		name: "far",
		serverId: elsewhere,
	});
	const otherId = await stack(
		billing.environmentId,
		"ledger",
		"services:\n  web:\n    image: nginx:alpine\n  db:\n    image: postgres:17\n  cache:\n    image: redis:8\n    networks: [default, panara-cloud-network]\n",
	);
	await eve.mutation(api.infra.domains.create, {
		owner: { kind: "compose", id: otherId },
		host: "ledger.example.com",
		https: false,
		certificateType: "none",
		serviceName: "web",
		port: 80,
	});
	await t.run((ctx) =>
		ctx.db.patch("compose", otherId, {
			services: ["web", "db", "cache"],
			status: "done",
		}),
	);
	const composeId = await stack(shop.environmentId, "shop");
	const names = await t.run(async (ctx) => ({
		application: (await ctx.db.get("applications", applicationId))?.appName,
		far: (await ctx.db.get("applications", farId))?.appName,
		other: (await ctx.db.get("compose", otherId))?.appName,
	}));
	const agent = asAgent(t, await addAgent(t));
	return {
		t,
		eve,
		agent,
		serverId,
		billing,
		shop,
		stack,
		otherId,
		composeId,
		application: names.application as string,
		far: names.far as string,
		other: names.other as string,
	};
};

type Seed = Awaited<ReturnType<typeof seed>>;

const lease = async (s: Seed, composeId = s.composeId) => {
	await s.eve.mutation(api.compose.deploy.deploy, { composeId });
	const claim = await s.agent.mutation(api.agent.claimNext, {});
	if (!claim) throw new Error("expected a job");
	return { jobId: claim.jobId, leaseId: claim.leaseId };
};

// The agent's question, asked once per seed under one deploy's lease (the
// server runs one job at a time); other stacks are asked about directly.
const leases = new WeakMap<Seed, { jobId: Id<"jobs">; leaseId: string }>();

const taken = async (s: Seed, names: string[], composeId = s.composeId) => {
	if (composeId !== s.composeId) {
		return (
			await s.t.run(async (ctx) =>
				takenSharedNames(
					ctx,
					(await ctx.db.get("compose", composeId)) as Doc<"compose">,
					names,
				),
			)
		).sort();
	}
	const held = leases.get(s) ?? (await lease(s));
	leases.set(s, held);
	return (
		await s.agent.query(api.compose.agent.takenNames, { ...held, names })
	).sort();
};

const setServices = (
	t: TestConvex,
	composeId: Id<"compose">,
	names: string[],
) => t.run((ctx) => ctx.db.patch("compose", composeId, { services: names }));

describe("names on the shared network that belong to someone else", () => {
	test("another service's app name on the server is taken, in any letter case; one on another server is not", async () => {
		const s = await seed();
		expect(
			await taken(s, [
				s.application.toUpperCase(),
				s.other,
				s.far,
				"rabbitmq",
				"app",
			]),
		).toEqual([s.application.toUpperCase(), s.other].sort());
	});

	test("a database's app name is taken", async () => {
		const s = await seed();
		const databaseId = await s.eve.action(api.databases.databases.create, {
			environmentId: s.billing.environmentId,
			engine: "postgres",
			name: "main",
			serverId: s.serverId,
		});
		const appName = (
			await s.t.run((ctx) => ctx.db.get("databases", databaseId))
		)?.appName as string;
		expect(await taken(s, [appName])).toEqual([appName]);
	});

	test("the stack's own app name and names are its own", async () => {
		const s = await seed();
		const own = (await s.t.run((ctx) => ctx.db.get("compose", s.composeId)))
			?.appName as string;
		await setServices(s.t, s.composeId, ["app"]);
		expect(await taken(s, [own, `${own}-app-1`, "app"])).toEqual([]);
	});

	test("another stack's container names are taken, whichever project it is in", async () => {
		const s = await seed();
		const sibling = await s.stack(s.shop.environmentId, "sibling");
		await setServices(s.t, sibling, ["worker"]);
		const siblingName = (await s.t.run((ctx) => ctx.db.get("compose", sibling)))
			?.appName as string;
		expect(
			await taken(s, [
				`${s.other}-web-1`,
				`${s.other.toUpperCase()}-DB`,
				`${s.other}_cache`,
				`${s.other}-web-12`,
				`${s.other}-queue-1`,
				`${s.other}-web-1-extra`,
				`${siblingName}-worker-1`,
			]),
		).toEqual(
			[
				`${s.other}-web-1`,
				`${s.other.toUpperCase()}-DB`,
				`${s.other}_cache`,
				`${s.other}-web-12`,
				`${siblingName}-worker-1`,
			].sort(),
		);
	});

	test("another stack's service name is taken: a member cannot answer to db, cache or web there", async () => {
		const s = await seed();
		expect(await taken(s, ["DB", "Cache", "web", "app", "queue"])).toEqual(
			["Cache", "DB", "web"].sort(),
		);
	});

	test("stacks that shared names before 0.2.2 keep them; one that did not cannot take them", async () => {
		const s = await seed();
		// Before 0.2.2: Billing's ledger and Shop's stack, neither isolated,
		// both route `web`; ledger also put `cache` on the shared network and
		// Shop's stack kept its own `db` off it.
		await s.eve.mutation(api.compose.crud.update, {
			composeId: s.otherId,
			isolatedDeployment: false,
		});
		await s.eve.mutation(api.compose.crud.update, {
			composeId: s.composeId,
			isolatedDeployment: false,
		});
		await s.t.run(async (ctx) => {
			const file = await ctx.db
				.query("composeFiles")
				.withIndex("by_composeId", (q) => q.eq("composeId", s.composeId))
				.unique();
			await ctx.db.patch("composeFiles", file?._id as Id<"composeFiles">, {
				content:
					"services:\n  web:\n    image: nginx:alpine\n  db:\n    image: postgres:17\n",
			});
		});
		await s.eve.mutation(api.infra.domains.create, {
			owner: { kind: "compose", id: s.composeId },
			host: "shop.example.com",
			https: false,
			certificateType: "none",
			serviceName: "web",
			port: 80,
		});
		await setServices(s.t, s.composeId, ["web", "db"]);

		vi.useFakeTimers();
		try {
			expect(await s.t.mutation(internal.install.migrate, {})).toContain(
				"grant-compose-shared-names",
			);
			await s.t.finishAllScheduledFunctions(vi.runAllTimers, 100);
		} finally {
			vi.useRealTimers();
		}
		const grants = await s.t.run((ctx) =>
			ctx.db.query("composeSharedNameGrants").collect(),
		);
		expect(
			Object.fromEntries(
				grants.map((row) => [row.composeId, row.names.sort()]),
			),
		).toEqual({ [s.otherId]: ["cache", "web"], [s.composeId]: ["web"] });

		// Both deploy as they did; shop's own `db` stays off the shared network.
		expect(await taken(s, ["web", "WEB"])).toEqual([]);
		expect(await taken(s, ["web", "cache"], s.otherId)).toEqual([]);
		expect(await taken(s, ["db"])).toEqual(["db"]);
		// A stack made after 0.2.2 was installed has no grant.
		const latecomer = await s.stack(s.shop.environmentId, "latecomer");
		expect(await taken(s, ["web"], latecomer)).toEqual(["web"]);
	});

	test("a grant holds only on the server it was made for", async () => {
		const s = await seed();
		await s.t.run(async (ctx) => {
			const compose = await ctx.db.get("compose", s.composeId);
			await ctx.db.insert("composeSharedNameGrants", {
				organizationId: "org2",
				composeId: s.composeId,
				serverId: compose?.serverId,
				names: ["web"],
			});
		});
		expect(await taken(s, ["web"])).toEqual([]);
		await s.t.run(async (ctx) => {
			const grant = await ctx.db.query("composeSharedNameGrants").first();
			await ctx.db.patch("composeSharedNameGrants", grant?._id as never, {
				serverId: undefined,
			});
		});
		expect(await taken(s, ["web"])).toEqual(["web"]);
	});

	test("deleting a stack deletes its grant", async () => {
		const s = await seed();
		await s.t.run((ctx) =>
			ctx.db.insert("composeSharedNameGrants", {
				organizationId: "org2",
				composeId: s.composeId,
				serverId: s.serverId,
				names: ["web"],
			}),
		);
		await s.eve.mutation(api.compose.crud.remove, {
			composeId: s.composeId,
			deleteVolumes: false,
		});
		expect(
			await s.t.run((ctx) => ctx.db.query("composeSharedNameGrants").collect()),
		).toEqual([]);
	});

	test("a stack that was never deployed has no container names", async () => {
		const s = await seed();
		await s.t.run((ctx) =>
			ctx.db.patch("compose", s.otherId, { services: undefined }),
		);
		expect(await taken(s, [`${s.other}-web-1`])).toEqual([]);
	});

	test("only the agent holding the job's lease is answered", async () => {
		const s = await seed();
		const held = await lease(s);
		await expect(
			s.eve.query(api.compose.agent.takenNames, { ...held, names: ["web"] }),
		).rejects.toThrow(/Agent authentication required/);
		const stranger = asAgent(s.t, await addAgent(s.t));
		await expect(
			stranger.query(api.compose.agent.takenNames, {
				...held,
				names: ["web"],
			}),
		).rejects.toThrow(/Lease lost/);
		await expect(
			s.agent.query(api.compose.agent.takenNames, {
				...held,
				leaseId: "other",
				names: ["web"],
			}),
		).rejects.toThrow(/Lease lost/);
	});
});

describe("a compose file is checked for another service's names when it is saved", () => {
	const save = (s: Seed, composeFile: string) =>
		s.eve.mutation(api.compose.crud.saveFile, {
			composeId: s.composeId,
			composeFile,
		});
	const on = (service: string) =>
		`services:\n${service}\nnetworks:\n  panara-cloud-network: { external: true }\n`;

	test("the four ways to take another service's app name are refused", async () => {
		const s = await seed();
		const name = s.application;
		await expect(
			save(
				s,
				on(
					`  ${name}:\n    image: alpine\n    networks: [panara-cloud-network]`,
				),
			),
		).rejects.toThrow(
			new RegExp(`services\\.${name}: the name "${name}" belongs to another`),
		);
		await expect(
			save(
				s,
				on(
					`  a:\n    image: alpine\n    container_name: ${name}\n    networks: [panara-cloud-network]`,
				),
			),
		).rejects.toThrow(/services\.a\.container_name: the name/);
		await expect(
			save(
				s,
				on(
					`  a:\n    image: alpine\n    hostname: ${name.toUpperCase()}\n    networks: [panara-cloud-network]`,
				),
			),
		).rejects.toThrow(/services\.a\.hostname: the name/);
		await expect(
			save(
				s,
				on(
					`  a:\n    image: alpine\n    networks:\n      panara-cloud-network:\n        aliases: [${name}]`,
				),
			),
		).rejects.toThrow(/services\.a\.networks\.panara-cloud-network\.aliases/);
		// Off the shared network the name reaches nobody else.
		await save(
			s,
			`services:\n  a:\n    image: alpine\n    hostname: ${name}\n`,
		);
	});

	test("a service a domain routes to is on the shared network: its key is checked", async () => {
		const s = await seed();
		const name = s.application;
		const file = (image: string) =>
			`services:\n  ${name}:\n    image: ${image}\n`;
		await save(s, file("nginx:alpine"));
		await s.eve.mutation(api.compose.crud.update, {
			composeId: s.composeId,
			isolatedDeployment: false,
		});
		await s.eve.mutation(api.infra.domains.create, {
			owner: { kind: "compose", id: s.composeId },
			host: "shop.example.com",
			https: false,
			certificateType: "none",
			serviceName: name,
			port: 80,
		});
		await expect(save(s, file("nginx:1.29"))).rejects.toThrow(
			new RegExp(
				`services\\.${name}: the name "${name}" belongs to another service on this server, and panara-cloud-network is shared with other projects; rename the service, or keep it off panara-cloud-network by turning on "Isolated network" and not listing panara-cloud-network in its networks`,
			),
		);
		await s.eve.mutation(api.compose.crud.update, {
			composeId: s.composeId,
			isolatedDeployment: true,
		});
		await save(s, file("nginx:1.29"));
	});

	test("a member's db on the shared network is refused while another stack has a db; the admin's is not", async () => {
		const s = await seed();
		const file = on(
			"  db:\n    image: postgres:17\n    networks: [panara-cloud-network, default]",
		);
		await expect(save(s, file)).rejects.toThrow(
			'These names belong to another service on this server: services.db: the name "db" belongs to another service on this server, and panara-cloud-network is shared with other projects; rename the service, or keep it off panara-cloud-network by turning on "Isolated network" and not listing panara-cloud-network in its networks',
		);
		await expect(
			save(
				s,
				on(
					"  a:\n    image: alpine\n    hostname: cache\n    networks: [panara-cloud-network]",
				),
			),
		).rejects.toThrow(/services\.a\.hostname: the name "cache"/);
		// Off the shared network, or renamed, it is the stack's own.
		await save(s, "services:\n  db:\n    image: postgres:17\n");
		await save(
			s,
			on(
				"  shop-db:\n    image: postgres:17\n    networks: [panara-cloud-network]",
			),
		);

		const admin = asUser(s.t, "admin");
		const { environmentId } = await admin.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Panel",
		});
		const ledger = await admin.mutation(api.compose.crud.create, {
			environmentId,
			name: "ledger",
			composeFile: STACK,
		});
		await setServices(s.t, ledger, ["db"]);
		await admin.mutation(api.compose.crud.create, {
			environmentId,
			name: "also-db",
			composeFile: file,
		});
	});

	test("a catalogue stack with app and db deploys for a member: isolated, nothing on the shared network", async () => {
		const s = await seed();
		await save(
			s,
			"services:\n  app:\n    image: ghost:6\n    environment:\n      database__connection__host: db\n    depends_on: [db]\n  db:\n    image: mysql:8\n",
		);
		await s.eve.mutation(api.infra.domains.create, {
			owner: { kind: "compose", id: s.composeId },
			host: "blog.example.com",
			https: false,
			certificateType: "none",
			serviceName: "app",
			port: 2368,
		});
		await save(
			s,
			"services:\n  app:\n    image: ghost:6.1\n    environment:\n      database__connection__host: db\n    depends_on: [db]\n  db:\n    image: mysql:8\n",
		);
		const names = await s.t.run(async (ctx) => {
			const compose = (await ctx.db.get(
				"compose",
				s.composeId,
			)) as Doc<"compose">;
			return storedSharedNames(
				ctx,
				compose,
				"services:\n  app:\n    image: ghost:6\n  db:\n    image: mysql:8\n",
			);
		});
		expect(names).toEqual([]);
		// Turned off, the routed app joins the shared network under a name
		// that is free here; db stays off it.
		await s.eve.mutation(api.compose.crud.update, {
			composeId: s.composeId,
			isolatedDeployment: false,
		});
		expect(await taken(s, ["app"])).toEqual([]);
	});

	test("names nobody else holds are saved: hostname rabbitmq, and app with db", async () => {
		const s = await seed();
		await save(
			s,
			on(
				"  rabbitmq:\n    image: rabbitmq:4.1-management\n    hostname: rabbitmq\n    networks: [panara-cloud-network]",
			),
		);
		await save(
			s,
			on(
				"  app:\n    image: nginx:alpine\n    networks: [panara-cloud-network, default]\n  db:\n    image: postgres:17",
			),
		);
	});

	describe("the instance administrator's stacks on the shared network", () => {
		const REFUSED =
			'These names belong to another service on this server: services.db: the name "db" belongs to another service on this server, and panara-cloud-network is shared with other projects; rename the service, or keep it off panara-cloud-network by turning on "Isolated network" and not listing panara-cloud-network in its networks';
		const DB = on(
			"  db:\n    image: postgres:17\n    networks: [panara-cloud-network, default]",
		);
		const panel = async () => {
			const s = await seed();
			const admin = asUser(s.t, "admin");
			const { environmentId } = await admin.mutation(api.projects.create, {
				organizationId: "org1",
				name: "Panel",
			});
			const ledger = await admin.mutation(api.compose.crud.create, {
				environmentId,
				name: "ledger",
				composeFile: STACK,
			});
			await setServices(s.t, ledger, ["db"]);
			const create = (name: string, composeFile = STACK) =>
				admin.mutation(api.compose.crud.create, {
					environmentId,
					name,
					composeFile,
				});
			return { s, admin, create };
		};

		test("not isolated, a db another stack has is refused", async () => {
			const { s, admin, create } = await panel();
			const composeId = await create("app");
			await admin.mutation(api.compose.crud.update, {
				composeId,
				isolatedDeployment: false,
			});
			await expect(
				admin.mutation(api.compose.crud.saveFile, {
					composeId,
					composeFile: DB,
				}),
			).rejects.toThrow(REFUSED);
			const stored = await s.t.run((ctx) =>
				ctx.db
					.query("composeFiles")
					.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
					.unique(),
			);
			expect(stored?.content).toBe(STACK);
		});

		test("isolated, the same file is allowed", async () => {
			const { admin, create } = await panel();
			const composeId = await create("app");
			await admin.mutation(api.compose.crud.saveFile, {
				composeId,
				composeFile: DB,
			});
		});

		test("turning off Isolated network with a db another stack has is refused", async () => {
			const { s, admin, create } = await panel();
			const composeId = await create("also-db", DB);
			await expect(
				admin.mutation(api.compose.crud.update, {
					composeId,
					isolatedDeployment: false,
				}),
			).rejects.toThrow(REFUSED);
			expect(
				(await s.t.run((ctx) => ctx.db.get("compose", composeId)))
					?.isolatedDeployment,
			).toBe(true);
			const free = await create("free");
			await admin.mutation(api.compose.crud.update, {
				composeId: free,
				isolatedDeployment: false,
			});
		});

		test("a member's stack is still checked at save and at deploy, not when Isolated network is turned off", async () => {
			const s = await seed();
			await expect(save(s, DB)).rejects.toThrow(REFUSED);
			await save(s, "services:\n  db:\n    image: postgres:17\n");
			await s.eve.mutation(api.infra.domains.create, {
				owner: { kind: "compose", id: s.composeId },
				host: "shop.example.com",
				https: false,
				certificateType: "none",
				serviceName: "db",
				port: 5432,
			});
			await s.eve.mutation(api.compose.crud.update, {
				composeId: s.composeId,
				isolatedDeployment: false,
			});
			expect(await taken(s, ["db"])).toEqual(["db"]);
		});
	});

	test("the instance administrator's file in the root organization is not held to it", async () => {
		const s = await seed();
		const admin = asUser(s.t, "admin");
		const { environmentId } = await admin.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Panel",
		});
		const first = await admin.mutation(api.compose.crud.create, {
			environmentId,
			name: "first",
			composeFile: STACK,
		});
		const appName = (await s.t.run((ctx) => ctx.db.get("compose", first)))
			?.appName as string;
		await admin.mutation(api.compose.crud.create, {
			environmentId,
			name: "second",
			composeFile: on(
				`  a:\n    image: alpine\n    hostname: ${appName}\n    networks: [panara-cloud-network]`,
			),
		});
	});
});
