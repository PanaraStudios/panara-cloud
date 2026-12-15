import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { asSession, authFetch, authSetup, signIn } from "./authTest.setup";
import { STEP_UP_REQUIRED } from "./lib/stepUp";
import {
	addAgent,
	addMember,
	addServer,
	asAgent,
	bootstrapAdmin,
	SITE_URL,
	setup,
	type TestConvex,
} from "./test.setup";

// A stolen browser session of the instance administrator, with "Confirm
// identity for dangerous actions" on in the root organization and no recent
// sign-in: every write that needs the instance administrator, and every
// change to where a root organization service runs or what it runs, asks
// for a step-up. Ported from the security reviews' proofs of concept.

// No test here may reach the network: the catalog refresh setBaseUrl
// schedules, mail delivery and DNS providers all go through fetch.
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

const create = (t: TestConvex, model: string, data: Record<string, unknown>) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: { model, data },
	} as never) as Promise<{ _id: string }>;

const stepUpError = expect.objectContaining({
	data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
});

const seedRoot = async () => {
	const t = setup();
	const now = Date.now();
	const { _id: ownerId } = await create(t, "user", {
		name: "admin",
		email: "admin@example.test",
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	});
	const { _id: org } = await create(t, "organization", {
		name: "Panel",
		slug: "panel",
		createdAt: now,
	});
	await addMember(t, org, ownerId, "owner");
	await bootstrapAdmin(t, ownerId, "admin@example.test");
	const { _id: sessionId } = await create(t, "session", {
		token: "admin-session-token",
		userId: ownerId,
		expiresAt: now + 7 * 24 * 60 * 60 * 1000,
		createdAt: now,
		updatedAt: now,
	});
	const owner = t.withIdentity({
		subject: ownerId,
		issuer: SITE_URL,
		sessionId,
	});
	const { environmentId } = await owner.mutation(api.projects.create, {
		organizationId: org,
		name: "Panel apps",
	});
	const agent = asAgent(t, await addAgent(t));
	const stepUpOn = (organizationId = org) =>
		t.run(async (ctx) => {
			await ctx.db.insert("organizationSecurity", {
				organizationId,
				requireStepUp: true,
			});
		});
	const grant = () =>
		t.mutation(internal.stepUp.grant, {
			sessionId,
			userId: ownerId,
			organizationId: org,
			method: "password",
		});
	const audit = () =>
		t.run(async (ctx) =>
			(await ctx.db.query("auditEvents").take(500)).map((row) => ({
				action: row.action,
				details: row.details,
			})),
		);
	return {
		t,
		org,
		ownerId,
		sessionId,
		owner,
		environmentId,
		agent,
		stepUpOn,
		grant,
		audit,
	};
};

type Agent = ReturnType<typeof asAgent>;

const claim = async (agent: Agent, kind: string) => {
	for (let i = 0; i < 50; i++) {
		const next = await agent.mutation(api.agent.claimNext, {});
		if (!next) break;
		const lease = { jobId: next.jobId, leaseId: next.leaseId };
		if (next.spec.kind === kind) return { lease, spec: next.spec };
		await agent.mutation(api.agent.complete, {
			...lease,
			result: { kind: "none" },
		});
	}
	throw new Error(`No ${kind} job queued`);
};

describe("instance email (the account takeover chain)", () => {
	test("a stolen session can't swap the email provider, so the chain stops before any reset mail", async () => {
		const { t, adminId } = await authSetup("admin@example.test");
		await addMember(t, "org1", adminId, "owner");
		await t.run(async (ctx) => {
			await ctx.db.insert("organizationSecurity", {
				organizationId: "org1",
				requireStepUp: true,
			});
		});
		// 1. The session is stolen; its sign-in is no longer recent.
		const stolen = await signIn(t, "admin@example.test");
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const attacker = asSession(t, stolen);

		// 2. Pointing account email at the attacker's endpoint is refused.
		await expect(
			attacker.action(api.email.saveProvider, {
				provider: "resend",
				from: "Panara Cloud <no-reply@attacker.example.test>",
				apiKey: "re_attacker_controlled_key",
				baseUrl: "https://mail.attacker.example.test",
			}),
		).rejects.toThrow(stepUpError);
		expect(
			await t.run((ctx) => ctx.db.query("emailProvider").first()),
		).toBeNull();

		// 3. A reset request mails nothing anywhere: no provider was saved, and
		// this instance has no other email, so the request is refused.
		const reset = await authFetch(t, "/request-password-reset", {
			body: { email: "admin@example.test", redirectTo: "/reset-password" },
		});
		expect(reset.status).not.toBe(200);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(network).toEqual([]);

		// 4. So the setting stays on and the session can't turn it off.
		await expect(
			attacker.mutation(api.security.setRequireStepUp, {
				organizationId: "org1",
				enabled: false,
			}),
		).rejects.toThrow(stepUpError);
		const row = await t.run((ctx) =>
			ctx.db.query("organizationSecurity").first(),
		);
		expect(row?.requireStepUp).toBe(true);
	});

	test("after a step-up the provider is saved and disconnected, and both are audited", async () => {
		const { t, adminId } = await authSetup("admin@example.test");
		await addMember(t, "org1", adminId, "owner");
		await t.run(async (ctx) => {
			await ctx.db.insert("organizationSecurity", {
				organizationId: "org1",
				requireStepUp: true,
			});
		});
		const session = await signIn(t, "admin@example.test");
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const admin = asSession(t, session);
		await expect(admin.mutation(api.email.disconnect, {})).rejects.toThrow(
			stepUpError,
		);
		await t.mutation(internal.stepUp.grant, {
			sessionId: session.sessionId,
			userId: session.userId,
			organizationId: "org1",
			method: "password",
		});
		await admin.action(api.email.saveProvider, {
			provider: "opensend",
			from: "Panara Cloud <no-reply@mail.example.test>",
			apiKey: "os_test_secret_key_1234",
		});
		await admin.mutation(api.email.disconnect, {});
		const actions = await t.run(async (ctx) =>
			(await ctx.db.query("auditEvents").take(100)).map((row) => row.action),
		);
		expect(actions).toEqual(
			expect.arrayContaining([
				"email.provider_update",
				"email.provider_remove",
			]),
		);
	});
});

describe("instance-wide settings", () => {
	test("the template catalog address asks, and nothing is scheduled", async () => {
		const s = await seedRoot();
		await s.stepUpOn();
		await expect(
			s.owner.mutation(api.platform.templates.setBaseUrl, {
				baseUrl: "https://attacker.example.test/templates",
			}),
		).rejects.toThrow(stepUpError);
		const settings = await s.t.run((ctx) =>
			ctx.db.query("webServerSettings").first(),
		);
		expect(settings?.templatesBaseUrl).toBeUndefined();
		const scheduled = await s.t.run((ctx) =>
			ctx.db.system.query("_scheduled_functions").take(10),
		);
		expect(scheduled).toEqual([]);

		await s.grant();
		await s.owner.mutation(api.platform.templates.setBaseUrl, {
			baseUrl: "https://templates.example.test",
		});
		expect(await s.audit()).toContainEqual({
			action: "instance.update",
			details: { what: "template catalog address" },
		});
	});

	test("panel settings ask; reads and read-only jobs don't", async () => {
		const s = await seedRoot();
		await s.stepUpOn();
		await expect(
			s.owner.mutation(api.infra.webServer.updateServerIp, {
				serverIp: "203.0.113.9",
			}),
		).rejects.toThrow(stepUpError);
		await expect(
			s.owner.mutation(api.platform.deployTargets.setRemoteServersOnly, {
				remoteServersOnly: true,
			}),
		).rejects.toThrow(stepUpError);
		await expect(
			s.owner.mutation(api.infra.docker.setDockerCleanup, { enabled: true }),
		).rejects.toThrow(stepUpError);
		// Reads.
		await s.owner.query(api.infra.webServer.getLocalBuildsConcurrency, {});
		await s.owner.mutation(api.infra.snapshots.refresh, {
			kind: "containers",
		});
		await s.owner.mutation(api.infra.docker.health, { sinceHours: 1 });
	});

	test("telemetry for the panel host asks and is audited", async () => {
		const s = await seedRoot();
		await s.stepUpOn();
		await expect(
			s.owner.action(api.platform.telemetryActions.create, {
				organizationId: s.org,
				name: "Loki",
				providerType: "loki",
				signals: ["logs"],
				endpoint: "https://logs.attacker.example.test",
				apiKey: "token",
				extraConfig: { username: "1", tenantId: "t" },
			}),
		).rejects.toThrow(stepUpError);
		expect(
			await s.t.run((ctx) => ctx.db.query("telemetryProviders").first()),
		).toBeNull();

		await s.grant();
		const providerId = (await s.owner.action(
			api.platform.telemetryActions.create,
			{
				organizationId: s.org,
				name: "Loki",
				providerType: "loki",
				signals: ["logs"],
				endpoint: "https://logs.example.test",
				apiKey: "token",
				extraConfig: { username: "1", tenantId: "t" },
			},
		)) as Id<"telemetryProviders">;
		await s.owner.mutation(api.platform.telemetry.setVectorTargetProviders, {
			organizationId: s.org,
			providerIds: [providerId],
		});
		const actions = (await s.audit()).map((row) => row.action);
		expect(actions).toEqual(
			expect.arrayContaining(["telemetry.create", "telemetry.targets_update"]),
		);
	});

	test("DNS providers and records ask before the provider is called", async () => {
		const s = await seedRoot();
		const dnsProviderId = await s.t.run((ctx) =>
			ctx.db.insert("dnsProviders", {
				organizationId: s.org,
				name: "Cloudflare",
				providerType: "cloudflare",
				config: {},
			} as never),
		);
		await s.stepUpOn();
		await expect(
			s.owner.action(api.platform.dnsActions.createRecord, {
				dnsProviderId,
				zoneId: "zone",
				type: "A",
				name: "panel.example.test",
				content: "203.0.113.66",
			} as never),
		).rejects.toThrow(stepUpError);
		await expect(
			s.owner.action(api.platform.dnsActions.deleteRecord, {
				dnsProviderId,
				zoneId: "zone",
				recordId: "r1",
			}),
		).rejects.toThrow(stepUpError);
		await expect(
			s.owner.mutation(api.platform.dns.remove, { dnsProviderId }),
		).rejects.toThrow(stepUpError);
		expect(network).toEqual([]);
	});
});

describe("rollbacks", () => {
	test("bringing back an old settings snapshot asks like the change itself", async () => {
		const s = await seedRoot();
		const { owner, agent } = s;
		const applicationId = await owner.mutation(
			api.applications.applications.create,
			{ environmentId: s.environmentId, name: "Watchtower", appName: "wt" },
		);
		await owner.mutation(api.applications.applications.saveGitSource, {
			applicationId,
			source: {
				type: "git",
				url: "https://example.com/team/wt.git",
				branch: "main",
				buildPath: "/",
				submodules: false,
			},
		});
		await owner.mutation(api.applications.applications.saveRollbackSettings, {
			applicationId,
			enabled: true,
			keep: 5,
		});
		const sockId = await owner.mutation(api.applications.mounts.create, {
			applicationId,
			mount: {
				type: "bind",
				hostPath: "/var/run/docker.sock",
				mountPath: "/var/run/docker.sock",
			},
		});
		await owner.mutation(api.applications.applications.update, {
			applicationId,
			command: "sh -c old-entrypoint",
		});
		await owner.mutation(api.applications.deploy.deploy, { applicationId });
		const { lease } = await claim(agent, "application.deploy");
		await agent.action(api.applications.agent.recordRollback, {
			...lease,
			version: 1,
			image: "wt:v1",
			localTag: "wt:v1",
		});
		await agent.mutation(api.agent.complete, {
			...lease,
			result: { kind: "none" },
		});
		await owner.mutation(api.applications.mounts.remove, { mountId: sockId });
		await owner.mutation(api.applications.applications.update, {
			applicationId,
			command: null,
		});

		await s.stepUpOn();
		const [v1] = await owner.query(api.applications.rollbacks.list, {
			applicationId,
		});
		await expect(
			owner.mutation(api.applications.rollbacks.rollback, {
				rollbackId: v1?._id as Id<"applicationRollbacks">,
			}),
		).rejects.toThrow(stepUpError);
		await expect(claim(agent, "application.rollback")).rejects.toThrow(
			"No application.rollback job queued",
		);

		await s.grant();
		await owner.mutation(api.applications.rollbacks.rollback, {
			rollbackId: v1?._id as Id<"applicationRollbacks">,
		});
		await claim(agent, "application.rollback");
	});
});

describe("servers", () => {
	const connection = async (
		t: TestConvex,
		serverId: Id<"servers">,
		changes: { ipAddress?: string; port?: number; username?: string },
	) => {
		const server = await t.run((ctx) => ctx.db.get("servers", serverId));
		return {
			serverId,
			name: server?.name ?? "s",
			ipAddress: changes.ipAddress ?? server?.ipAddress ?? "",
			port: changes.port ?? server?.port ?? 22,
			username: changes.username ?? server?.username ?? "root",
			sshKeyId: server?.sshKeyId,
			serverType: "deploy" as const,
			enableDockerCleanup: false,
		};
	};

	test("moving a server or forgetting its host key asks, and is audited", async () => {
		const s = await seedRoot();
		const serverId = await addServer(s.t, s.org, "10.0.0.7");
		await s.t.run((ctx) =>
			ctx.db.patch("servers", serverId, { sshHostKey: "SHA256:pinned" }),
		);
		await s.stepUpOn();
		for (const change of [
			{ ipAddress: "203.0.113.66" },
			{ port: 2222 },
			{ username: "deploy" },
		]) {
			await expect(
				s.owner.mutation(
					api.servers.update,
					await connection(s.t, serverId, change),
				),
			).rejects.toThrow(stepUpError);
		}
		await expect(
			s.owner.mutation(api.servers.resetHostKey, { serverId }),
		).rejects.toThrow(stepUpError);
		// Renaming doesn't move anything.
		await s.owner.mutation(api.servers.update, {
			...(await connection(s.t, serverId, {})),
			name: "renamed",
		});
		const kept = await s.t.run((ctx) => ctx.db.get("servers", serverId));
		expect(kept?.ipAddress).toBe("10.0.0.7");
		expect(kept?.sshHostKey).toBe("SHA256:pinned");

		await s.grant();
		await s.owner.mutation(
			api.servers.update,
			await connection(s.t, serverId, { ipAddress: "203.0.113.66" }),
		);
		await s.owner.mutation(api.servers.resetHostKey, { serverId });
		const actions = (await s.audit()).map((row) => row.action);
		expect(actions).toEqual(
			expect.arrayContaining(["server.update", "server.host_key_reset"]),
		);
	});

	test("a server of another organization that runs a root service asks under the root's setting", async () => {
		const s = await seedRoot();
		const { _id: other } = await create(s.t, "organization", {
			name: "Other",
			slug: "other",
			createdAt: Date.now(),
		});
		await addMember(s.t, other, s.ownerId, "owner");
		const serverId = await addServer(s.t, other, "10.0.0.9");
		const applicationId = await s.owner.mutation(
			api.applications.applications.create,
			{ environmentId: s.environmentId, name: "Api", appName: "api" },
		);
		// Not reachable through the API (services use their organization's
		// servers); the rule holds even for rows that predate that check.
		await s.t.run((ctx) =>
			ctx.db.patch("applications", applicationId, { serverId }),
		);
		await s.stepUpOn(s.org);
		await expect(
			s.owner.mutation(
				api.servers.update,
				await connection(s.t, serverId, { ipAddress: "203.0.113.66" }),
			),
		).rejects.toThrow(stepUpError);
	});
});

describe("regression: the root workflow after one step-up", () => {
	test("create an app on the panel host, set image, env, domain, deploy; the agent claims a trusted job", async () => {
		const s = await seedRoot();
		await s.stepUpOn();
		await expect(
			s.owner.mutation(api.applications.applications.create, {
				environmentId: s.environmentId,
				name: "Web",
				appName: "web",
			}),
		).rejects.toThrow(stepUpError);
		await s.grant();
		const applicationId = await s.owner.mutation(
			api.applications.applications.create,
			{ environmentId: s.environmentId, name: "Web", appName: "web" },
		);
		await s.owner.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "nginx:alpine",
		});
		await s.owner.action(api.applications.applications.saveEnvironment, {
			applicationId,
			env: "A=1",
		});
		await s.owner.mutation(api.infra.domains.create, {
			owner: { kind: "application", id: applicationId },
			host: "web.example.test",
			port: 80,
			https: false,
			certificateType: "none",
		});
		await s.owner.mutation(api.applications.deploy.deploy, { applicationId });
		const { lease, spec } = await claim(s.agent, "application.deploy");
		expect((spec as { trusted?: boolean }).trusted).toBe(true);
		expect(
			await s.agent.query(api.applications.agent.getDeployContext, lease),
		).not.toBeNull();
		await s.agent.mutation(api.agent.complete, {
			...lease,
			result: { kind: "none" },
		});
		expect(await s.audit()).toContainEqual({
			action: "instance.update",
			details: { what: "service placed on the Panara Cloud server" },
		});
	});
});

describe("panel backup downloads", () => {
	test("a link to a panel backup asks for the step-up, a service backup's does not change", async () => {
		const { owner, org, stepUpOn, grant } = await seedRoot();
		await stepUpOn();
		await grant();
		const destinationId = await owner.action(
			api.databases.destinations.create,
			{
				organizationId: org,
				name: "minio",
				accessKey: "minio-access",
				bucket: "backups",
				region: "us-east-1",
				endpoint: "http://203.0.113.5:9000",
				additionalFlags: [],
				secretAccessKey: "minio-secret-key-123",
			},
		);
		const panelBackupId = await owner.mutation(
			api.databases.panelBackups.create,
			{
				destinationId,
				cronExpression: "0 5 * * *",
				enabled: false,
				prefix: "panel",
			},
		);
		vi.setSystemTime(Date.now() + SIX_MINUTES);
		const args = { panelBackupId, fileName: "2026-01-01T00-00-00.tar.gz" };
		await expect(
			owner.action(api.databases.downloads.getDownloadUrl, args),
		).rejects.toThrow(stepUpError);
		await grant();
		const { url } = await owner.action(
			api.databases.downloads.getDownloadUrl,
			args,
		);
		expect(url).toContain("X-Amz-Credential=minio-access%2F");
	});
});
