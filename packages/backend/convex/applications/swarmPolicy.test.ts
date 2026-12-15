import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { addMember, asUser, grantMember, setup } from "../test.setup";

// org1 is the root organization; alice (its owner) is the instance admin.
const seed = async () => {
	const t = setup();
	await addMember(t, "org1", "alice", "owner");
	await addMember(t, "org1", "mallory", "member");
	const alice = asUser(t, "alice");
	const { environmentId } = await alice.mutation(api.projects.create, {
		organizationId: "org1",
		name: "Web",
	});
	const serverId = await t.run(async (ctx) =>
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
	const panelApp = await alice.mutation(api.applications.applications.create, {
		environmentId,
		name: "Panel side",
	});
	const serverApp = await alice.mutation(api.applications.applications.create, {
		environmentId,
		name: "Edge side",
		serverId,
	});
	await grantMember(t, "org1", "mallory", {
		services: [panelApp, serverApp],
		flags: { canCreateServices: true },
	});
	return { t, alice, mallory: asUser(t, "mallory"), panelApp, serverApp };
};

const ROUTER = [
	{ key: "traefik.enable", value: "true" },
	{ key: "traefik.http.routers.x.rule", value: "Host(`panel.test`)" },
];

describe("swarm settings members may set", () => {
	test("members cannot add traefik.* or panara-cloud.* labels", async () => {
		const { mallory, panelApp } = await seed();
		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: panelApp,
				labelsSwarm: ROUTER,
			}),
		).rejects.toThrow(/reserved/);
		await expect(
			mallory.mutation(api.applications.applications.update, {
				applicationId: panelApp,
				labelsSwarm: [{ key: " Traefik.http.routers.y.rule", value: "x" }],
			}),
		).rejects.toThrow(/reserved/);
		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: panelApp,
				labelsSwarm: [{ key: "panara-cloud.service", value: "other" }],
			}),
		).rejects.toThrow(/reserved/);
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			labelsSwarm: [{ key: "com.example.team", value: "web" }],
		});
	});

	test("the instance admin keeps router labels", async () => {
		const { alice, panelApp } = await seed();
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			labelsSwarm: ROUTER,
		});
	});

	test("members cannot join the host network or unknown networks", async () => {
		const { mallory, serverApp } = await seed();
		for (const Target of ["host", "bridge", "ingress", "someone-else"]) {
			await expect(
				mallory.mutation(api.applications.settings.updateServiceSettings, {
					applicationId: serverApp,
					networkSwarm: [{ Target }],
				}),
			).rejects.toThrow(/not an overlay network/);
		}
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			networkSwarm: [{ Target: "panara-cloud-network" }],
		});
	});

	test("members cannot give a service the panel's or another service's name as a network alias", async () => {
		const { t, alice, mallory, panelApp, serverApp } = await seed();
		const other = await t.run(
			async (ctx) => (await ctx.db.get("applications", serverApp))?.appName,
		);
		for (const [applicationId, alias] of [
			[panelApp, "panara-cloud-convex"],
			[panelApp, " Panara-Cloud-Traefik"],
			[panelApp, other as string],
			[serverApp, (other as string).toUpperCase()],
		] as const) {
			await expect(
				mallory.mutation(api.applications.settings.updateServiceSettings, {
					applicationId,
					networkSwarm: [{ Target: "panara-cloud-network", Aliases: [alias] }],
				}),
			).rejects.toThrow(/Network alias .* choose another alias/);
			await expect(
				mallory.mutation(api.applications.applications.update, {
					applicationId,
					networkSwarm: [{ Target: "panara-cloud-network", Aliases: [alias] }],
				}),
			).rejects.toThrow(/Network alias .* choose another alias/);
		}
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			networkSwarm: [{ Target: "panara-cloud-network", Aliases: ["api"] }],
		});
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			networkSwarm: [
				{ Target: "panara-cloud-network", Aliases: ["panara-cloud-extra"] },
			],
		});
	});

	test("a database's network aliases are checked the same way", async () => {
		const { t, alice, mallory } = await seed();
		const { environmentId } = await alice.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Data",
		});
		const serverId = await t.run(
			async (ctx) => (await ctx.db.query("servers").first())?._id,
		);
		const databaseId = await alice.action(api.databases.databases.create, {
			environmentId,
			engine: "postgres",
			name: "pg",
			serverId,
		});
		await grantMember(t, "org1", "mallory", {
			services: [databaseId],
			flags: { canCreateServices: true },
		});
		await expect(
			mallory.mutation(api.databases.databases.updateServiceSettings, {
				databaseId,
				networkSwarm: [
					{ Target: "panara-cloud-network", Aliases: ["panara-cloud-convex"] },
				],
			}),
		).rejects.toThrow(/Network alias panara-cloud-convex/);
	});

	test("members may only use json-file, local and none", async () => {
		const { alice, mallory, panelApp } = await seed();
		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: panelApp,
				logDriverSwarm: {
					Name: "syslog",
					Options: [{ key: "syslog-address", value: "tcp://10.0.0.8:514" }],
				},
			}),
		).rejects.toThrow(/json-file, local, or none/);
		await expect(
			mallory.mutation(api.applications.applications.update, {
				applicationId: panelApp,
				logDriverSwarm: {
					Name: "json-file",
					Options: [{ key: "splunk-url", value: "https://logs.example" }],
				},
			}),
		).rejects.toThrow(/splunk-url is not available/);
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			logDriverSwarm: {
				Name: "json-file",
				Options: [
					{ key: "max-size", value: "10m" },
					{ key: "max-file", value: "3" },
				],
			},
		});
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			logDriverSwarm: { Name: "syslog" },
		});
		const overview = await mallory.query(api.applications.settings.overview, {
			applicationId: panelApp,
		});
		expect(overview?.logDriversLimited).toBe(true);
		const adminView = await alice.query(api.applications.settings.overview, {
			applicationId: panelApp,
		});
		expect(adminView?.logDriversLimited).toBe(false);
	});

	test("members may set max-buffer-size up to 64m", async () => {
		const { alice, mallory, panelApp } = await seed();
		const withBuffer = (value: string) => ({
			Name: "json-file",
			Options: [
				{ key: "mode", value: "non-blocking" },
				{ key: "max-buffer-size", value },
			],
		});
		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: panelApp,
				logDriverSwarm: withBuffer("1g"),
			}),
		).rejects.toThrow("Log driver option max-buffer-size must be at most 64m");
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			logDriverSwarm: withBuffer("64m"),
		});
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: panelApp,
			logDriverSwarm: withBuffer("1g"),
		});
	});

	test("reserved host ports cannot be published, even by the admin", async () => {
		const { alice, mallory, panelApp, serverApp } = await seed();
		for (const [who, applicationId, port] of [
			[mallory, panelApp, 443],
			[mallory, serverApp, 80],
			[mallory, panelApp, 3210],
			[alice, panelApp, 443],
		] as const) {
			await expect(
				who.mutation(api.applications.settings.updateServiceSettings, {
					applicationId,
					endpointSpecSwarm: {
						Ports: [
							{ PublishedPort: port, TargetPort: 80, PublishMode: "ingress" },
						],
					},
				}),
			).rejects.toThrow(/managed by Panara Cloud/);
			await expect(
				who.mutation(api.infra.ports.create, {
					owner: { kind: "application", id: applicationId },
					publishedPort: port,
					targetPort: 80,
					protocol: "tcp",
					publishMode: "ingress",
				}),
			).rejects.toThrow(/managed by Panara Cloud/);
		}
		// Panel ports are only reserved on the Panara Cloud server.
		await mallory.mutation(api.infra.ports.create, {
			owner: { kind: "application", id: serverApp },
			publishedPort: 3000,
			targetPort: 3000,
			protocol: "tcp",
			publishMode: "ingress",
		});
	});
});

// A network has no project: an administrator isolates a service by moving
// it to one, and whoever joins that network reaches the service.
describe("networks a member may join", () => {
	const seedNetwork = async () => {
		const seeded = await seed();
		const { t, alice } = seeded;
		const serverId = (await t.run(
			async (ctx) => (await ctx.db.query("servers").first())?._id,
		)) as Id<"servers">;
		const { environmentId } = await alice.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Billing",
		});
		const billingApp = await alice.mutation(
			api.applications.applications.create,
			{ environmentId, name: "Billing", serverId },
		);
		const networkId = await t.run((ctx) =>
			ctx.db.insert("networks", {
				organizationId: "org1",
				serverId,
				name: "billing-private",
				driver: "overlay",
				internal: false,
				attachable: true,
				enableIPv4: true,
				enableIPv6: false,
				status: "created",
			}),
		);
		await alice.mutation(api.applications.applications.updateNetworks, {
			applicationId: billingApp,
			networkIds: [networkId],
			detachPanaraCloudNetwork: true,
		});
		return { ...seeded, serverId, environmentId, networkId, billingApp };
	};
	const REFUSED =
		"Network billing-private is not attached to a service you can access; ask an owner or admin to attach it to this service";

	test("not the network another project's service was isolated on, by any path", async () => {
		const { t, alice, mallory, serverApp, serverId, environmentId, networkId } =
			await seedNetwork();
		await expect(
			mallory.mutation(api.applications.applications.updateNetworks, {
				applicationId: serverApp,
				networkIds: [networkId],
				detachPanaraCloudNetwork: false,
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: serverApp,
				networkSwarm: [{ Target: "billing-private" }],
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.applications.applications.update, {
				applicationId: serverApp,
				networkSwarm: [{ Target: "billing-private" }],
			}),
		).rejects.toThrow(REFUSED);

		const databaseId = await alice.action(api.databases.databases.create, {
			environmentId,
			engine: "postgres",
			name: "pg",
			serverId,
		});
		const composeId = await alice.mutation(api.compose.crud.create, {
			environmentId,
			name: "stack",
			composeFile: "services:\n  web:\n    image: nginx\n",
			serverId,
		});
		await grantMember(t, "org1", "mallory", {
			services: [serverApp, databaseId, composeId],
		});
		await expect(
			mallory.mutation(api.databases.databases.updateNetworks, {
				databaseId,
				networkIds: [networkId],
				detachPanaraCloudNetwork: false,
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.databases.databases.updateServiceSettings, {
				databaseId,
				networkSwarm: [{ Target: "billing-private" }],
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.compose.crud.update, {
				composeId,
				serviceNetworks: [
					{
						serviceName: "web",
						networkIds: [networkId],
						detachPanaraCloudNetwork: false,
					},
				],
			}),
		).rejects.toThrow(REFUSED);
		const stored = await t.run(async (ctx) => ({
			app: await ctx.db.get("applications", serverApp),
			database: await ctx.db.get("databases", databaseId),
			compose: await ctx.db.get("compose", composeId),
		}));
		expect(stored.app?.networkIds).toBeUndefined();
		expect(stored.app?.networkSwarm).toBeUndefined();
		expect(stored.database?.networkIds).toBeUndefined();
		expect(stored.compose?.serviceNetworks).toBeUndefined();
	});

	// Explicit swarm targets replace the picker's networks when the service
	// runs, so a picker attachment stored under them is not in effect.
	test("not through a picker attachment that explicit swarm targets override", async () => {
		const { t, alice, mallory, serverApp, serverId, environmentId, networkId } =
			await seedNetwork();
		const second = await alice.mutation(api.applications.applications.create, {
			environmentId,
			name: "Second",
			serverId,
		});
		const databaseId = await alice.action(api.databases.databases.create, {
			environmentId,
			engine: "postgres",
			name: "pg",
			serverId,
		});
		await grantMember(t, "org1", "mallory", {
			services: [serverApp, second, databaseId],
		});
		await alice.mutation(api.applications.applications.updateNetworks, {
			applicationId: serverApp,
			networkIds: [networkId],
			detachPanaraCloudNetwork: false,
		});
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			networkSwarm: [{ Target: "panara-cloud-network" }],
		});
		await expect(
			mallory.mutation(api.applications.applications.updateNetworks, {
				applicationId: second,
				networkIds: [networkId],
				detachPanaraCloudNetwork: false,
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.databases.databases.updateServiceSettings, {
				databaseId,
				networkSwarm: [{ Target: "billing-private" }],
			}),
		).rejects.toThrow(REFUSED);

		// An explicit target is in effect and counts.
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			networkSwarm: [{ Target: "billing-private" }],
		});
		await mallory.mutation(api.applications.applications.updateNetworks, {
			applicationId: second,
			networkIds: [networkId],
			detachPanaraCloudNetwork: false,
		});
	});

	// Removing the explicit targets puts the service on the picker's networks
	// stored under them, whoever stored those.
	test("not by removing the swarm targets that override a stored picker attachment", async () => {
		const { t, alice, mallory, serverApp, serverId, environmentId, networkId } =
			await seedNetwork();
		const databaseId = await alice.action(api.databases.databases.create, {
			environmentId,
			engine: "postgres",
			name: "pg",
			serverId,
		});
		await grantMember(t, "org1", "mallory", {
			services: [serverApp, databaseId],
		});
		const isolated = [{ Target: "panara-cloud-network" }];
		await alice.mutation(api.applications.applications.updateNetworks, {
			applicationId: serverApp,
			networkIds: [networkId],
			detachPanaraCloudNetwork: false,
		});
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			networkSwarm: isolated,
		});
		await alice.mutation(api.databases.databases.updateNetworks, {
			databaseId,
			networkIds: [networkId],
			detachPanaraCloudNetwork: false,
		});
		await alice.mutation(api.databases.databases.updateServiceSettings, {
			databaseId,
			networkSwarm: isolated,
		});

		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: serverApp,
				clear: ["networkSwarm"],
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: serverApp,
				networkSwarm: [],
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.applications.applications.update, {
				applicationId: serverApp,
				networkSwarm: [],
			}),
		).rejects.toThrow(REFUSED);
		await expect(
			mallory.mutation(api.databases.databases.updateServiceSettings, {
				databaseId,
			}),
		).rejects.toThrow(REFUSED);
		const stored = await t.run(async (ctx) => ({
			app: await ctx.db.get("applications", serverApp),
			database: await ctx.db.get("databases", databaseId),
		}));
		expect(stored.app?.networkSwarm).toEqual(isolated);
		expect(stored.database?.networkSwarm).toEqual(isolated);

		// Other settings are saved as before while the targets stay.
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			clear: ["labelsSwarm"],
			networkSwarm: isolated,
		});
		await mallory.mutation(api.databases.databases.updateServiceSettings, {
			databaseId,
			networkSwarm: isolated,
		});

		// Once an owner removes the targets from one service it is on the
		// network, and the member may then do the same on another.
		await alice.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: serverApp,
			clear: ["networkSwarm"],
		});
		await mallory.mutation(api.databases.databases.updateServiceSettings, {
			databaseId,
		});
	});

	test("a network one of their services is already on, and any network for owners, admins and members who manage Docker networks", async () => {
		const { t, alice, mallory, panelApp, serverApp, serverId, networkId } =
			await seedNetwork();
		const { environmentId } = await alice.mutation(api.projects.create, {
			organizationId: "org1",
			name: "Second",
		});
		const second = await alice.mutation(api.applications.applications.create, {
			environmentId,
			name: "Second",
			serverId,
		});
		await alice.mutation(api.applications.applications.updateNetworks, {
			applicationId: serverApp,
			networkIds: [networkId],
			detachPanaraCloudNetwork: false,
		});
		await grantMember(t, "org1", "mallory", {
			services: [panelApp, serverApp, second],
		});
		// Saving what an admin attached, and attaching it to another of
		// their services.
		await mallory.mutation(api.applications.applications.updateNetworks, {
			applicationId: serverApp,
			networkIds: [networkId],
			detachPanaraCloudNetwork: true,
		});
		await mallory.mutation(api.applications.applications.updateNetworks, {
			applicationId: second,
			networkIds: [networkId],
			detachPanaraCloudNetwork: false,
		});
		await mallory.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: second,
			networkSwarm: [{ Target: "billing-private" }],
		});

		const {
			t: t2,
			mallory: manager,
			serverApp: theirs,
			networkId: any,
		} = await seedNetwork();
		await grantMember(t2, "org1", "mallory", {
			flags: { canCreateServices: true, canAccessToDocker: true },
		});
		await manager.mutation(api.applications.applications.updateNetworks, {
			applicationId: theirs,
			networkIds: [any],
			detachPanaraCloudNetwork: false,
		});
	});
});
