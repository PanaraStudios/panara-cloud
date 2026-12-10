import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashContent } from "./compose/deployedFile";
import type { AuditAction } from "./lib/auditActions";
import { encryptSecret } from "./lib/crypto";
import { STEP_UP_REQUIRED } from "./lib/stepUp";
import {
	addMember,
	addServer,
	bootstrapAdmin,
	SITE_URL,
	setup,
	type TestConvex,
} from "./test.setup";

// Every dangerous function an organization's "Confirm identity for dangerous
// actions" covers: refused without a recent step-up of the caller's session
// in that organization, done with one, and written to the audit log.

const create = (t: TestConvex, model: string, data: Record<string, unknown>) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: { model, data },
	} as never) as Promise<{ _id: string }>;

const seed = async () => {
	const t = setup();
	const now = Date.now();
	const user = async (email: string) =>
		(
			await create(t, "user", {
				name: email.split("@")[0],
				email,
				emailVerified: true,
				createdAt: now,
				updatedAt: now,
			})
		)._id;
	const ownerId = await user("owner@example.test");
	const memberId = await user("member@example.test");
	await create(t, "account", {
		userId: memberId,
		accountId: memberId,
		providerId: "credential",
		password: "not-a-real-hash",
		createdAt: now,
		updatedAt: now,
	});
	const { _id: org } = await create(t, "organization", {
		name: "Acme",
		slug: "acme",
		createdAt: now,
	});
	await addMember(t, org, ownerId, "owner");
	await addMember(t, org, memberId, "member");
	// A live Better Auth session: grants of a signed-out one count for
	// nothing.
	const { _id: sessionId } = await create(t, "session", {
		token: "owner-session-token",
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
	const { projectId, environmentId } = await owner.mutation(
		api.projects.create,
		{ organizationId: org, name: "Shop" },
	);
	return {
		t,
		org,
		ownerId,
		memberId,
		sessionId,
		owner,
		projectId,
		environmentId,
	};
};

type Seeded = Awaited<ReturnType<typeof seed>>;

const turnOn = (t: TestConvex, organizationId: string) =>
	t.run((ctx) =>
		ctx.db.insert("organizationSecurity", {
			organizationId,
			requireStepUp: true,
		}),
	);

const confirm = (s: Seeded, organizationId = s.org) =>
	s.t.run((ctx) =>
		ctx.db.insert("stepUpGrants", {
			sessionId: s.sessionId,
			userId: s.ownerId,
			organizationId,
			method: "password",
			expiresAt: Date.now() + 60_000,
		}),
	);

const secret = (value: string) => encryptSecret(value);

const createDatabase = async (s: Seeded) =>
	(await s.owner.action(api.databases.databases.create, {
		environmentId: s.environmentId,
		engine: "postgres",
		name: "Main DB",
		appName: "main-db",
		databaseName: "shop",
		databaseUser: "shop",
		databasePassword: "a-database-password-123",
	})) as Id<"databases">;

const createDestination = (s: Seeded) =>
	s.owner.action(api.databases.destinations.create, {
		organizationId: s.org,
		name: "minio",
		provider: "Minio",
		accessKey: "minio-access",
		bucket: "backups",
		region: "us-east-1",
		endpoint: "http://203.0.113.5:9000",
		additionalFlags: [],
		secretAccessKey: "minio-secret-key",
	});

// An application with a named volume mount, which volume backups accept.
const appWithVolume = async (s: Seeded) => {
	const applicationId = await s.owner.mutation(
		api.applications.applications.create,
		{ environmentId: s.environmentId, name: "Web", appName: "web" },
	);
	await s.t.run((ctx) =>
		ctx.db.insert("mounts", {
			organizationId: s.org,
			owner: { kind: "application", id: applicationId },
			type: "volume",
			volumeName: "web-data",
			mountPath: "/data",
		}),
	);
	return { applicationId, destinationId: await createDestination(s) };
};

const SCHEDULE = {
	name: "nightly",
	cronExpression: "0 9 * * *",
	shellType: "bash" as const,
	command: "",
	script: "echo hello",
	enabled: true,
};

const createSchedule = async (s: Seeded, enabled = true) => {
	const serverId = await addServer(s.t, s.org, "10.0.0.7");
	return await s.owner.mutation(api.platform.schedules.create, {
		organizationId: s.org,
		target: { kind: "server", serverId },
		...SCHEDULE,
		enabled,
	});
};

type Case = {
	name: string;
	action: AuditAction;
	// Builds what the call acts on while the setting is still off.
	prepare: (s: Seeded) => Promise<() => Promise<unknown>>;
};

const cases: Case[] = [
	{
		name: "projects.remove",
		action: "project.delete",
		prepare: async (s) => async () =>
			await s.owner.mutation(api.projects.remove, { projectId: s.projectId }),
	},
	{
		name: "projects.setEnv",
		action: "project.env_update",
		prepare: async (s) => async () =>
			await s.owner.action(api.projects.setEnv, {
				projectId: s.projectId,
				env: "API_URL=https://example.test",
			}),
	},
	{
		name: "environments.remove",
		action: "environment.delete",
		prepare: async (s) => {
			const environmentId = await s.owner.mutation(api.environments.create, {
				projectId: s.projectId,
				name: "staging",
			});
			return async () =>
				await s.owner.mutation(api.environments.remove, {
					environmentId: environmentId as Id<"environments">,
				});
		},
	},
	{
		name: "environments.setEnv",
		action: "environment.env_update",
		prepare: async (s) => async () =>
			await s.owner.action(api.environments.setEnv, {
				environmentId: s.environmentId,
				env: "TOKEN_NAME=value-not-logged",
			}),
	},
	{
		name: "applications.remove",
		action: "service.delete",
		prepare: async (s) => {
			const applicationId = await s.owner.mutation(
				api.applications.applications.create,
				{ environmentId: s.environmentId, name: "Web" },
			);
			return async () =>
				await s.owner.mutation(api.applications.applications.remove, {
					applicationId,
				});
		},
	},
	{
		name: "compose.crud.remove",
		action: "service.delete",
		prepare: async (s) => {
			const composeId = await s.owner.mutation(api.compose.crud.create, {
				environmentId: s.environmentId,
				name: "Stack",
				composeFile: "services:\n  web:\n    image: nginx:alpine\n",
			});
			return async () =>
				await s.owner.mutation(api.compose.crud.remove, { composeId });
		},
	},
	{
		name: "databases.remove",
		action: "service.delete",
		prepare: async (s) => {
			const databaseId = await s.owner.action(api.databases.databases.create, {
				environmentId: s.environmentId,
				engine: "postgres",
				name: "Main DB",
				appName: "main-db",
				databaseName: "shop",
				databaseUser: "shop",
				databasePassword: "a-database-password-123",
			});
			return async () =>
				await s.owner.mutation(api.databases.databases.remove, {
					databaseId: databaseId as Id<"databases">,
				});
		},
	},
	{
		name: "servers.remove",
		action: "server.delete",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.mutation(api.servers.remove, { serverId });
		},
	},
	{
		name: "sshKeys.create",
		action: "ssh_key.create",
		prepare: async (s) => async () =>
			await s.owner.action(api.sshKeys.create, {
				organizationId: s.org,
				name: "deploy key",
				publicKey: "ssh-ed25519 AAAAC3Nza panel",
				privateKey:
					"-----BEGIN OPENSSH PRIVATE KEY-----\nmaterial\n-----END OPENSSH PRIVATE KEY-----",
			}),
	},
	{
		name: "sshKeys.update",
		action: "ssh_key.update",
		prepare: async (s) => {
			const sshKeyId = await s.t.run((ctx) =>
				ctx.db.insert("sshKeys", {
					organizationId: s.org,
					name: "old",
					publicKey: "ssh-ed25519 AAAA",
				}),
			);
			return async () =>
				await s.owner.mutation(api.sshKeys.update, { sshKeyId, name: "new" });
		},
	},
	{
		name: "sshKeys.remove",
		action: "ssh_key.delete",
		prepare: async (s) => {
			const sshKeyId = await s.t.run((ctx) =>
				ctx.db.insert("sshKeys", {
					organizationId: s.org,
					name: "old",
					publicKey: "ssh-ed25519 AAAA",
				}),
			);
			return async () =>
				await s.owner.mutation(api.sshKeys.remove, { sshKeyId });
		},
	},
	{
		name: "platform.apiKeys.create",
		action: "api_key.create",
		prepare: async (s) => async () =>
			await s.owner.action(api.platform.apiKeys.create, {
				organizationId: s.org,
				name: "ci",
			}),
	},
	{
		name: "platform.apiKeys.revoke",
		action: "api_key.revoke",
		prepare: async (s) => {
			const { apiKeyId } = await s.owner.action(api.platform.apiKeys.create, {
				organizationId: s.org,
				name: "ci",
			});
			return async () =>
				await s.owner.mutation(api.platform.apiKeys.revoke, { apiKeyId });
		},
	},
	{
		name: "sources.registries.insert (create)",
		action: "registry.create",
		prepare: async (s) => async () =>
			await s.owner.mutation(internal.sources.registries.insert, {
				organizationId: s.org,
				registryName: "GHCR",
				registryUrl: "ghcr.io",
				username: "someone",
				password: await secret("registry-password-value"),
			}),
	},
	{
		name: "sources.registries.remove",
		action: "registry.delete",
		prepare: async (s) => {
			const registryId = await s.t.run((ctx) =>
				ctx.db.insert("registries", {
					organizationId: s.org,
					registryName: "GHCR",
					username: "someone",
					registryUrl: "ghcr.io",
					registryType: "cloud",
				}),
			);
			return async () =>
				await s.owner.mutation(api.sources.registries.remove, { registryId });
		},
	},
	{
		name: "sources.providers.insert (create)",
		action: "git_provider.create",
		prepare: async (s) => async () =>
			await s.owner.mutation(internal.sources.providers.insert, {
				organizationId: s.org,
				name: "GitLab",
				config: {
					type: "gitlab",
					gitlabUrl: "https://gitlab.example.com",
					applicationId: "app",
				},
				connected: false,
				secrets: [],
			}),
	},
	{
		name: "sources.providers.remove",
		action: "git_provider.delete",
		prepare: async (s) => {
			const gitProviderId = await s.owner.mutation(
				internal.sources.providers.insert,
				{
					organizationId: s.org,
					name: "GitLab",
					config: {
						type: "gitlab",
						gitlabUrl: "https://gitlab.example.com",
						applicationId: "app",
					},
					connected: false,
					secrets: [],
				},
			);
			return async () =>
				await s.owner.mutation(api.sources.providers.remove, {
					gitProviderId,
				});
		},
	},
	{
		name: "sources.github.beginManifest",
		action: "git_provider.create",
		prepare: async (s) => async () => {
			await s.owner.mutation(api.sources.github.beginManifest, {
				organizationId: s.org,
			});
			// Not a change yet: the GitHub callback creates the provider and
			// writes the event. The audit check below looks for it there.
			await s.t.mutation(internal.sources.github.createFromManifest, {
				organizationId: s.org,
				userId: s.ownerId,
				name: "GitHub",
				githubUrl: "https://github.com",
				appName: "https://github.com/apps/panara",
				appId: 1,
				clientId: "client",
				secrets: [],
			});
		},
	},
	{
		name: "platform.vault.insert (create)",
		action: "vault_provider.create",
		prepare: async (s) => async () =>
			await s.owner.mutation(internal.platform.vault.insert, {
				organizationId: s.org,
				name: "main",
				providerType: "hashicorp",
				config: { url: "https://vault.example.com" },
				assignments: [],
				secret: await secret(JSON.stringify({ token: "hvs.token" })),
			}),
	},
	{
		name: "platform.vault.remove",
		action: "vault_provider.delete",
		prepare: async (s) => {
			const vaultProviderId = await s.owner.mutation(
				internal.platform.vault.insert,
				{
					organizationId: s.org,
					name: "main",
					providerType: "hashicorp",
					config: { url: "https://vault.example.com" },
					assignments: [],
					secret: await secret(JSON.stringify({ token: "hvs.token" })),
				},
			);
			return async () =>
				await s.owner.mutation(api.platform.vault.remove, { vaultProviderId });
		},
	},
	{
		name: "platform.notifications.create",
		action: "notification.create",
		prepare: async (s) => async () =>
			await s.owner.action(api.platform.notifications.create, {
				organizationId: s.org,
				name: "slack",
				channel: { type: "slack", channel: "#deploys" },
				events: {
					appDeploy: true,
					appBuildError: false,
					databaseBackup: false,
					volumeBackup: false,
					dockerCleanup: false,
					serverThreshold: false,
					panelRestart: false,
					panelBackup: false,
				},
				credentials: { webhookUrl: "https://hooks.slack.com/services/x" },
			}),
	},
	{
		name: "databases.destinations.create",
		action: "destination.create",
		prepare: async (s) => async () =>
			await s.owner.action(api.databases.destinations.create, {
				organizationId: s.org,
				name: "minio",
				provider: "Minio",
				accessKey: "minio-access",
				bucket: "backups",
				region: "us-east-1",
				endpoint: "http://203.0.113.5:9000",
				additionalFlags: [],
				secretAccessKey: "minio-secret-key",
			}),
	},
	{
		name: "platform.notifications.remove",
		action: "notification.delete",
		prepare: async (s) => {
			const notificationId = await s.t.run((ctx) =>
				ctx.db.insert("notifications", {
					organizationId: s.org,
					name: "slack",
					channel: { type: "slack", channel: "#deploys" },
					events: {
						appDeploy: true,
						appBuildError: false,
						databaseBackup: false,
						volumeBackup: false,
						dockerCleanup: false,
						serverThreshold: false,
						panelRestart: false,
						panelBackup: false,
					},
				}),
			);
			return async () =>
				await s.owner.mutation(api.platform.notifications.remove, {
					notificationId,
				});
		},
	},
	{
		name: "databases.destinations.remove",
		action: "destination.delete",
		prepare: async (s) => {
			const destinationId = await s.owner.action(
				api.databases.destinations.create,
				{
					organizationId: s.org,
					name: "minio",
					provider: "Minio",
					accessKey: "minio-access",
					bucket: "backups",
					region: "us-east-1",
					endpoint: "http://203.0.113.5:9000",
					additionalFlags: [],
					secretAccessKey: "minio-secret-key",
				},
			);
			return async () =>
				await s.owner.mutation(api.databases.destinations.remove, {
					destinationId,
				});
		},
	},
	{
		name: "sources.providers.rename",
		action: "git_provider.update",
		prepare: async (s) => {
			const gitProviderId = await s.owner.mutation(
				internal.sources.providers.insert,
				{
					organizationId: s.org,
					name: "GitLab",
					config: {
						type: "gitlab",
						gitlabUrl: "https://gitlab.example.com",
						applicationId: "app",
					},
					connected: false,
					secrets: [],
				},
			);
			return async () =>
				await s.owner.mutation(api.sources.providers.rename, {
					gitProviderId,
					name: "Company GitLab",
				});
		},
	},
	{
		name: "sources.providers.toggleShare",
		action: "git_provider.update",
		prepare: async (s) => {
			const gitProviderId = await s.owner.mutation(
				internal.sources.providers.insert,
				{
					organizationId: s.org,
					name: "GitLab",
					config: {
						type: "gitlab",
						gitlabUrl: "https://gitlab.example.com",
						applicationId: "app",
					},
					connected: false,
					secrets: [],
				},
			);
			return async () =>
				await s.owner.mutation(api.sources.providers.toggleShare, {
					gitProviderId,
					sharedWithOrganization: true,
				});
		},
	},
	{
		name: "platform.vault.patch (update)",
		action: "vault_provider.update",
		prepare: async (s) => {
			const vaultProviderId = await s.owner.mutation(
				internal.platform.vault.insert,
				{
					organizationId: s.org,
					name: "main",
					providerType: "hashicorp",
					config: { url: "https://vault.example.com" },
					assignments: [],
					secret: await secret(JSON.stringify({ token: "hvs.token" })),
				},
			);
			return async () =>
				await s.owner.mutation(internal.platform.vault.patch, {
					vaultProviderId,
					name: "renamed",
					providerType: "hashicorp",
					config: { url: "https://vault.example.com" },
					assignments: [],
					secret: await secret(JSON.stringify({ token: "hvs.other" })),
				});
		},
	},
	{
		name: "databases.rebuild (deletes the data volumes)",
		action: "service.redeploy",
		prepare: async (s) => {
			const databaseId = await createDatabase(s);
			return async () =>
				await s.owner.mutation(api.databases.databases.rebuild, {
					databaseId,
				});
		},
	},
	{
		name: "databases.backups.remove",
		action: "backup.delete",
		prepare: async (s) => {
			const databaseId = await createDatabase(s);
			const backupId = await s.owner.mutation(api.databases.backups.create, {
				owner: { kind: "database", id: databaseId },
				databaseType: "postgres",
				database: "shop",
				destinationId: await createDestination(s),
				cronExpression: "0 9 * * *",
				timezone: "UTC",
				enabled: true,
				prefix: "/daily/",
				keepLatestCount: 3,
			});
			return async () =>
				await s.owner.mutation(api.databases.backups.remove, { backupId });
		},
	},
	{
		name: "databases.backups.restore",
		action: "backup.restore",
		prepare: async (s) => {
			const databaseId = await createDatabase(s);
			const destinationId = await createDestination(s);
			return async () =>
				await s.owner.mutation(api.databases.backups.restore, {
					owner: { kind: "database", id: databaseId },
					destinationId,
					backupFile: "main-db/daily/2026.sql.gz",
					databaseName: "shop",
					databaseType: "postgres",
				});
		},
	},
	{
		name: "databases.backups.restoreCompose",
		action: "backup.restore",
		prepare: async (s) => {
			const composeId = await s.owner.mutation(api.compose.crud.create, {
				environmentId: s.environmentId,
				name: "Stack",
				composeFile: "services:\n  db:\n    image: postgres:17\n",
			});
			const destinationId = await createDestination(s);
			return async () =>
				await s.owner.action(api.databases.backups.restoreCompose, {
					composeId,
					serviceName: "db",
					databaseUser: "postgres",
					destinationId,
					backupFile: "stack/daily/2026.sql.gz",
					databaseName: "shop",
					databaseType: "postgres",
				});
		},
	},
	{
		name: "databases.volumeBackups.remove",
		action: "backup.delete",
		prepare: async (s) => {
			const { applicationId, destinationId } = await appWithVolume(s);
			const volumeBackupId = await s.owner.mutation(
				api.databases.volumeBackups.create,
				{
					owner: { kind: "application", id: applicationId },
					name: "data",
					volumeName: "web-data",
					prefix: "",
					turnOff: false,
					cronExpression: "30 2 * * *",
					enabled: true,
					destinationId,
				},
			);
			return async () =>
				await s.owner.mutation(api.databases.volumeBackups.remove, {
					volumeBackupId,
				});
		},
	},
	{
		name: "databases.volumeBackups.restore",
		action: "backup.restore",
		prepare: async (s) => {
			const { applicationId, destinationId } = await appWithVolume(s);
			return async () =>
				await s.owner.mutation(api.databases.volumeBackups.restore, {
					owner: { kind: "application", id: applicationId },
					destinationId,
					volumeName: "web-data",
					backupFile: "web/data.tar",
				});
		},
	},
	{
		name: "infra.docker.run volumeRemove",
		action: "volume.delete",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.mutation(api.infra.docker.run, {
					serverId,
					action: { type: "volumeRemove", name: "old-data" },
				});
		},
	},
	{
		name: "infra.docker.cleanup volumes",
		action: "volume.delete",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.mutation(api.infra.docker.cleanup, {
					serverId,
					scope: "volumes",
				});
		},
	},
	{
		name: "users.provision (create with initial password)",
		action: "member.create",
		prepare: async (s) => {
			await bootstrapAdmin(s.t, s.ownerId, "owner@example.test");
			return async () =>
				await s.owner.mutation(internal.users.provision, {
					organizationId: s.org,
					email: "new@example.test",
					role: "member",
					passwordHash: "hashed",
				});
		},
	},
	{
		name: "users.createInvitation",
		action: "invitation.create",
		prepare: async (s) => async () =>
			await s.owner.mutation(internal.users.createInvitation, {
				organizationId: s.org,
				email: "invited@example.test",
				role: "admin",
			}),
	},
	{
		name: "applications.saveEnvironment",
		action: "service.env_update",
		prepare: async (s) => {
			const applicationId = await s.owner.mutation(
				api.applications.applications.create,
				{ environmentId: s.environmentId, name: "Web" },
			);
			return async () =>
				await s.owner.action(api.applications.applications.saveEnvironment, {
					applicationId,
					env: "PORT=3000",
				});
		},
	},
	{
		name: "compose.crud.setEnv",
		action: "service.env_update",
		prepare: async (s) => {
			const composeId = await s.owner.mutation(api.compose.crud.create, {
				environmentId: s.environmentId,
				name: "Stack",
				composeFile: "services:\n  web:\n    image: nginx:alpine\n",
			});
			return async () =>
				await s.owner.action(api.compose.crud.setEnv, {
					composeId,
					env: "PORT=3000",
				});
		},
	},
	{
		name: "databases.setEnv",
		action: "service.env_update",
		prepare: async (s) => {
			const databaseId = await createDatabase(s);
			return async () =>
				await s.owner.action(api.databases.databases.setEnv, {
					databaseId,
					env: "TZ=UTC",
				});
		},
	},
	{
		name: "databases.passwords.changePassword",
		action: "service.password_change",
		prepare: async (s) => {
			const databaseId = await createDatabase(s);
			return async () =>
				await s.owner.action(api.databases.passwords.changePassword, {
					databaseId,
					password: "another-database-password-456",
				});
		},
	},
	{
		name: "infra.domains.remove",
		action: "domain.delete",
		prepare: async (s) => {
			const composeId = await s.owner.mutation(api.compose.crud.create, {
				environmentId: s.environmentId,
				name: "Stack",
				composeFile: "services:\n  web:\n    image: nginx:alpine\n",
			});
			const domainId = await s.owner.mutation(api.infra.domains.create, {
				owner: { kind: "compose", id: composeId },
				host: "shop.example.com",
				port: 80,
				https: false,
				certificateType: "none",
				serviceName: "web",
			});
			return async () =>
				await s.owner.mutation(api.infra.domains.remove, { domainId });
		},
	},
	{
		name: "servers.setSetupScript",
		action: "server.setup_script_update",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.mutation(api.servers.setSetupScript, {
					serverId,
					script: "#!/bin/sh\necho hi\n",
				});
		},
	},
	{
		name: "infra.basicAuth.insert (create)",
		action: "basic_auth.create",
		prepare: async (s) => {
			const applicationId = await s.owner.mutation(
				api.applications.applications.create,
				{ environmentId: s.environmentId, name: "Web" },
			);
			return async () =>
				await s.owner.mutation(internal.infra.basicAuth.insert, {
					owner: { kind: "application", id: applicationId },
					username: "guest",
					passwordHash: "$apr1$hash",
				});
		},
	},
	{
		name: "infra.basicAuth.remove",
		action: "basic_auth.delete",
		prepare: async (s) => {
			const applicationId = await s.owner.mutation(
				api.applications.applications.create,
				{ environmentId: s.environmentId, name: "Web" },
			);
			const userId = await s.owner.mutation(internal.infra.basicAuth.insert, {
				owner: { kind: "application", id: applicationId },
				username: "guest",
				passwordHash: "$apr1$hash",
			});
			return async () =>
				await s.owner.mutation(api.infra.basicAuth.remove, { userId });
		},
	},
	{
		name: "applications.regenerateRefreshToken",
		action: "service.webhook_regenerate",
		prepare: async (s) => {
			const applicationId = await s.owner.mutation(
				api.applications.applications.create,
				{ environmentId: s.environmentId, name: "Web" },
			);
			return async () =>
				await s.owner.mutation(
					api.applications.applications.regenerateRefreshToken,
					{ applicationId },
				);
		},
	},
	{
		name: "compose.crud.regenerateRefreshToken",
		action: "service.webhook_regenerate",
		prepare: async (s) => {
			const composeId = await s.owner.mutation(api.compose.crud.create, {
				environmentId: s.environmentId,
				name: "Stack",
				composeFile: "services:\n  web:\n    image: nginx:alpine\n",
			});
			return async () =>
				await s.owner.mutation(api.compose.crud.regenerateRefreshToken, {
					composeId,
				});
		},
	},
	{
		name: "databases.panelBackups.restore",
		action: "panel.restore",
		prepare: async (s) => {
			const destinationId = await createDestination(s);
			return async () =>
				await s.owner.mutation(api.databases.panelBackups.restore, {
					destinationId,
					backupFile: "panara-cloud-panel/panel-backup-x.tar.gz",
				});
		},
	},
	{
		name: "live.sessions.open hostTerminal",
		action: "terminal.open",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.action(api.live.sessions.open, {
					request: { kind: "hostTerminal", organizationId: s.org, serverId },
				});
		},
	},
	{
		name: "live.sessions.open containerTerminal",
		action: "terminal.open",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.action(api.live.sessions.open, {
					request: {
						kind: "containerTerminal",
						scope: { type: "host", organizationId: s.org, serverId },
						containerId: "abc123def456",
						shell: "sh",
					},
				});
		},
	},
	{
		name: "live.sessions.open files",
		action: "files.open",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.action(api.live.sessions.open, {
					request: {
						kind: "files",
						scope: { type: "host", organizationId: s.org, serverId },
						target: { type: "volume", volumeName: "web-data" },
					},
				});
		},
	},
	{
		name: "platform.schedules.create",
		action: "schedule.create",
		prepare: async (s) => {
			const serverId = await addServer(s.t, s.org);
			return async () =>
				await s.owner.mutation(api.platform.schedules.create, {
					organizationId: s.org,
					target: { kind: "server", serverId },
					...SCHEDULE,
				});
		},
	},
	{
		name: "platform.schedules.update",
		action: "schedule.update",
		prepare: async (s) => {
			const scheduleId = await createSchedule(s);
			return async () =>
				await s.owner.mutation(api.platform.schedules.update, {
					scheduleId,
					...SCHEDULE,
					script: "echo changed",
				});
		},
	},
	{
		name: "platform.schedules.setEnabled (enabling)",
		action: "schedule.update",
		prepare: async (s) => {
			const scheduleId = await createSchedule(s, false);
			return async () =>
				await s.owner.mutation(api.platform.schedules.setEnabled, {
					scheduleId,
					enabled: true,
				});
		},
	},
	{
		name: "platform.schedules.runNow",
		action: "schedule.run",
		prepare: async (s) => {
			const scheduleId = await createSchedule(s);
			return async () =>
				await s.owner.mutation(api.platform.schedules.runNow, { scheduleId });
		},
	},
	{
		name: "users.setDeactivated",
		action: "member.deactivate",
		prepare: async (s) => async () =>
			await s.owner.mutation(api.users.setDeactivated, {
				organizationId: s.org,
				userId: s.memberId,
				deactivated: true,
			}),
	},
	{
		name: "users.passwordResetLink",
		action: "member.password_reset_link",
		prepare: async (s) => async () =>
			await s.owner.action(api.users.passwordResetLink, {
				organizationId: s.org,
				userId: s.memberId,
			}),
	},
	{
		name: "permissions.assign",
		action: "member.permissions_change",
		prepare: async (s) => async () =>
			await s.owner.mutation(api.permissions.assign, {
				organizationId: s.org,
				userId: s.memberId,
				accessedProjects: [s.projectId],
				accessedEnvironments: [],
				accessedServices: [],
				canCreateProjects: true,
				canDeleteProjects: false,
				canCreateServices: false,
				canDeleteServices: false,
				canCreateEnvironments: false,
				canDeleteEnvironments: false,
				canAccessToTraefikFiles: false,
				canAccessToDocker: false,
				canAccessToAPI: false,
				canAccessToSSHKeys: false,
				canAccessToGitProviders: false,
			}),
	},
];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('dangerous actions under "Confirm identity for dangerous actions"', () => {
	test.each(cases)(
		"$name: refused without a step-up, done and audited with one",
		async ({ action, prepare }) => {
			const s = await seed();
			const run = await prepare(s);
			await turnOn(s.t, s.org);
			await expect(run()).rejects.toThrow(
				expect.objectContaining({
					data: expect.objectContaining({
						code: STEP_UP_REQUIRED,
						organizationId: s.org,
					}),
				}),
			);
			expect(
				(await s.t.run((ctx) => ctx.db.query("auditEvents").collect())).filter(
					(row) => row.action === action,
				),
			).toEqual([]);
			// A step-up in another organization changes nothing.
			await confirm(s, "some-other-org");
			await expect(run()).rejects.toThrow(
				expect.objectContaining({
					data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
				}),
			);
			await confirm(s);
			await run();
			const events = (
				await s.t.run((ctx) => ctx.db.query("auditEvents").collect())
			).filter((row) => row.action === action);
			expect(events).toHaveLength(1);
			expect(events[0]).toMatchObject({
				organizationId: s.org,
				actorType: "user",
				actorUserId: s.ownerId,
				actorEmail: "owner@example.test",
				outcome: "success",
			});
		},
	);

	test.each(cases)(
		"$name: an expired step-up counts for nothing",
		async ({ prepare }) => {
			const s = await seed();
			const run = await prepare(s);
			await turnOn(s.t, s.org);
			await confirm(s);
			vi.setSystemTime(Date.now() + 61_000);
			await expect(run()).rejects.toThrow(
				expect.objectContaining({
					data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
				}),
			);
		},
	);

	test("with the setting off nothing asks, and audit rows still appear", async () => {
		const s = await seed();
		for (const name of ["projects.setEnv", "projects.remove"]) {
			const found = cases.find((c) => c.name === name);
			await (await found?.prepare(s))?.();
		}
		const actions = (
			await s.t.run((ctx) => ctx.db.query("auditEvents").collect())
		).map((row) => row.action);
		expect(actions).toEqual(
			expect.arrayContaining([
				"project.create",
				"project.delete",
				"project.env_update",
			]),
		);
	});

	test("variables are audited by name, never by value", async () => {
		const s = await seed();
		await s.owner.action(api.projects.setEnv, {
			projectId: s.projectId,
			env: "KEEP=1\nCHANGE=old\nDROP=gone",
		});
		await s.owner.action(api.projects.setEnv, {
			projectId: s.projectId,
			env: "KEEP=1\nCHANGE=super-secret-new-value\nADDED=another-secret",
		});
		const rows = await s.t.run((ctx) => ctx.db.query("auditEvents").collect());
		const last = rows
			.filter((row) => row.action === "project.env_update")
			.at(-1);
		expect(last?.details).toEqual({
			added: "ADDED",
			removed: "DROP",
			changed: "CHANGE",
		});
		expect(JSON.stringify(rows)).not.toMatch(/super-secret|another-secret/);
	});

	test("disabling a schedule or removing one doesn't ask, and is still audited", async () => {
		const s = await seed();
		const scheduleId = await createSchedule(s);
		await turnOn(s.t, s.org);
		await s.owner.mutation(api.platform.schedules.setEnabled, {
			scheduleId,
			enabled: false,
		});
		await s.owner.mutation(api.platform.schedules.remove, { scheduleId });
		const actions = (
			await s.t.run((ctx) => ctx.db.query("auditEvents").collect())
		).map((row) => row.action);
		expect(actions).toEqual(
			expect.arrayContaining(["schedule.update", "schedule.delete"]),
		);
	});
});

const stepUpRefused = expect.objectContaining({
	data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
});

describe("host access in the root organization", () => {
	const privileged =
		"services:\n  web:\n    image: nginx:alpine\n    privileged: true\n";
	const plain = "services:\n  web:\n    image: nginx:alpine\n";

	const rootCompose = async () => {
		const s = await seed();
		const composeId = await s.owner.mutation(api.compose.crud.create, {
			environmentId: s.environmentId,
			name: "Stack",
			composeFile: plain,
		});
		await turnOn(s.t, s.org);
		return { ...s, composeId };
	};

	test("putting back the deployed compose file asks like saving it", async () => {
		const s = await rootCompose();
		const { composeId } = s;
		const edited = `${plain}    restart: always\n`;
		await s.t.run(async (ctx) => {
			const file = await ctx.db
				.query("composeFiles")
				.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
				.unique();
			if (file)
				await ctx.db.patch("composeFiles", file._id, { content: edited });
			const jobId = await ctx.db.insert("jobs", {
				organizationId: s.org,
				partition: "local",
				group: `compose:${composeId}`,
				spec: { kind: "compose.deploy", composeId },
				status: "succeeded",
				attempts: 1,
				maxAttempts: 1,
				idempotent: false,
				cancelRequested: false,
				startedAt: Date.now() - 60_000,
			});
			await ctx.db.insert("composeDeployedFiles", {
				organizationId: s.org,
				composeId,
				content: plain,
				contentHash: await hashContent(plain),
				jobId,
				deployedAt: Date.now() - 30_000,
			});
			const hashes = await ctx.db
				.query("composeFileHashes")
				.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
				.unique();
			if (hashes) {
				await ctx.db.patch("composeFileHashes", hashes._id, {
					saved: await hashContent(edited),
					deployed: await hashContent(plain),
				});
			}
			await ctx.db.insert("serviceEvents", {
				organizationId: s.org,
				target: { kind: "compose", id: composeId },
				type: "config.composeFile",
				summary: "Compose file changed",
				appliesOnDeploy: true,
				reapply: "build",
			});
		});
		const discard = () =>
			s.owner.mutation(api.serviceEvents.discardPending, {
				target: { kind: "compose", id: composeId },
			});
		await expect(discard()).rejects.toThrow(stepUpRefused);
		await confirm(s);
		expect(await discard()).toEqual({
			discarded: ["config.composeFile"],
			kept: [],
		});
		expect(await s.owner.query(api.compose.crud.getFile, { composeId })).toBe(
			plain,
		);
	});

	test("any change to what a root organization compose service runs asks", async () => {
		const s = await rootCompose();
		const { composeId } = s;
		const changes: [string, () => Promise<unknown>][] = [
			[
				"a harmless-looking file edit",
				() =>
					s.owner.mutation(api.compose.crud.saveFile, {
						composeId,
						composeFile: `${plain}    restart: always\n`,
					}),
			],
			[
				"privileged",
				() =>
					s.owner.mutation(api.compose.crud.saveFile, {
						composeId,
						composeFile: privileged,
					}),
			],
			[
				"a custom command",
				() =>
					s.owner.mutation(api.compose.crud.update, {
						composeId,
						command:
							"run --rm --privileged --pid=host -v /:/host alpine chroot /host id",
					}),
			],
			[
				"the compose path",
				() =>
					s.owner.mutation(api.compose.crud.update, {
						composeId,
						composePath: "./other.yml",
					}),
			],
			[
				"the compose type",
				() =>
					s.owner.mutation(api.compose.crud.update, {
						composeId,
						composeType: "stack",
					}),
			],
			[
				"switching to raw",
				() =>
					s.owner.mutation(api.compose.crud.setSource, {
						composeId,
						source: { type: "raw" },
					}),
			],
			[
				"a git source",
				() =>
					s.owner.mutation(api.compose.crud.setSource, {
						composeId,
						source: {
							type: "git",
							gitSource: {
								type: "git",
								url: "https://example.com/repo.git",
								branch: "main",
								buildPath: "/",
								submodules: false,
							},
						},
					}),
			],
			[
				"a patch",
				() =>
					s.owner.mutation(api.applications.patches.save, {
						owner: { kind: "compose", id: composeId },
						filePath: "docker-compose.yml",
						content: privileged,
					}),
			],
		];
		for (const [, change] of changes) {
			await expect(change()).rejects.toThrow(stepUpRefused);
		}
		// Names stay as they were: not what the service runs.
		await s.owner.mutation(api.compose.crud.update, {
			composeId,
			name: "Renamed",
		});
		await confirm(s);
		for (const [, change] of changes) await change();
	});

	for (const [name, composeFile] of [
		[
			"a relative bind to /",
			"services:\n  web:\n    image: alpine\n    volumes:\n      - ../../../../../:/host:ro\n",
		],
		[
			"privileged through a merge key",
			"x-h: &h\n  privileged: true\n  pid: host\nservices:\n  web:\n    image: alpine\n    <<: *h\n",
		],
		[
			"interpolated privileged",
			"services:\n  web:\n    image: alpine\n    privileged: ${P:-true}\n",
		],
		[
			"a top-level volume bound to /",
			"services:\n  web:\n    image: alpine\n    volumes: [rootfs:/host]\nvolumes:\n  rootfs:\n    driver_opts: {type: none, o: bind, device: /}\n",
		],
	] as const) {
		test(`root organization: saving ${name} asks`, async () => {
			const s = await rootCompose();
			await expect(
				s.owner.mutation(api.compose.crud.saveFile, {
					composeId: s.composeId,
					composeFile,
				}),
			).rejects.toThrow(stepUpRefused);
		});
	}

	test("importing or duplicating into the root organization asks", async () => {
		const s = await rootCompose();
		await expect(
			s.owner.mutation(internal.platform.projectTransfer.applyDuplicate, {
				organizationId: s.org,
				sourceEnvironmentId: s.environmentId,
				target: { kind: "newProject", name: "Copy" },
				sections: {},
			}),
		).rejects.toThrow(stepUpRefused);
	});

	test("root organization swarm labels and networks ask", async () => {
		const s = await seed();
		await bootstrapAdmin(s.t, s.ownerId, "owner@example.test");
		const applicationId = await s.owner.mutation(
			api.applications.applications.create,
			{ environmentId: s.environmentId, name: "Web" },
		);
		await turnOn(s.t, s.org);
		const labels = () =>
			s.owner.mutation(api.applications.settings.updateServiceSettings, {
				applicationId,
				labelsSwarm: [{ key: "traefik.enable", value: "true" }],
			});
		await expect(labels()).rejects.toThrow(stepUpRefused);
		await confirm(s);
		await labels();
	});

	test("Traefik configuration writes ask, on the panel host and on servers", async () => {
		const s = await seed();
		await bootstrapAdmin(s.t, s.ownerId, "owner@example.test");
		const serverId = await addServer(s.t, s.org);
		await turnOn(s.t, s.org);
		const writes = [
			() =>
				s.owner.mutation(api.infra.webServer.writeTraefikFile, {
					serverId,
					path: "dynamic/extra.yml",
					content: "http: {}\n",
				}),
			() =>
				s.owner.mutation(api.infra.webServer.writeTraefikFile, {
					path: "dynamic/extra.yml",
					content: "http: {}\n",
				}),
			() =>
				s.owner.action(api.infra.webServer.setDashboard, {
					serverId,
					enabled: true,
				}),
		];
		for (const write of writes) {
			await expect(write()).rejects.toThrow(stepUpRefused);
		}
		await confirm(s);
		for (const write of writes) await write();
		expect(
			(await s.t.run((ctx) => ctx.db.query("auditEvents").collect())).filter(
				(row) => row.action === "traefik.update",
			),
		).toHaveLength(writes.length);
	});

	test("in other organizations a compose file asks only when it adds host access", async () => {
		const s = await seed();
		const now = Date.now();
		const { _id: otherOrg } = await create(s.t, "organization", {
			name: "Other",
			slug: "other",
			createdAt: now,
		});
		await addMember(s.t, otherOrg, s.ownerId, "owner");
		const { environmentId } = await s.owner.mutation(api.projects.create, {
			organizationId: otherOrg,
			name: "Elsewhere",
		});
		const composeId = await s.owner.mutation(api.compose.crud.create, {
			environmentId,
			name: "Stack",
			composeFile: plain,
			serverId: await addServer(s.t, otherOrg, "10.0.0.8"),
		});
		await turnOn(s.t, otherOrg);
		await s.owner.mutation(api.compose.crud.saveFile, {
			composeId,
			composeFile: `${plain}    restart: always\n`,
		});
		await s.owner.mutation(api.compose.crud.update, {
			composeId,
			command: "compose up -d",
		});
		for (const hostAccess of [
			privileged,
			"services:\n  web:\n    image: alpine\n    volumes:\n      - ./data:/data\n",
		]) {
			await expect(
				s.owner.mutation(api.compose.crud.saveFile, {
					composeId,
					composeFile: hostAccess,
				}),
			).rejects.toThrow(stepUpRefused);
		}
	});

	test("a bind mount asks in any organization; a volume mount only in the root one", async () => {
		const s = await seed();
		const { _id: otherOrg } = await create(s.t, "organization", {
			name: "Other",
			slug: "other",
			createdAt: Date.now(),
		});
		await addMember(s.t, otherOrg, s.ownerId, "owner");
		const elsewhere = await s.owner.mutation(api.projects.create, {
			organizationId: otherOrg,
			name: "Elsewhere",
		});
		const otherApp = await s.owner.mutation(
			api.applications.applications.create,
			{
				environmentId: elsewhere.environmentId,
				name: "Web",
				serverId: await addServer(s.t, otherOrg, "10.0.0.8"),
			},
		);
		const rootApp = await s.owner.mutation(
			api.applications.applications.create,
			{ environmentId: s.environmentId, name: "Web" },
		);
		await turnOn(s.t, s.org);
		await turnOn(s.t, otherOrg);
		const volume = {
			type: "volume",
			volumeName: "web-data",
			mountPath: "/data",
		} as const;
		await s.owner.mutation(api.applications.mounts.create, {
			applicationId: otherApp,
			mount: volume,
		});
		await expect(
			s.owner.mutation(api.applications.mounts.create, {
				applicationId: rootApp,
				mount: volume,
			}),
		).rejects.toThrow(stepUpRefused);
		const bind = () =>
			s.owner.mutation(api.applications.mounts.create, {
				applicationId: otherApp,
				mount: { type: "bind", hostPath: "/srv/shared", mountPath: "/shared" },
			});
		await expect(bind()).rejects.toThrow(stepUpRefused);
		await confirm(s, otherOrg);
		await bind();
	});

	test("a grant of a signed-out session counts for nothing", async () => {
		const s = await seed();
		await turnOn(s.t, s.org);
		await confirm(s);
		await s.t.run((ctx) =>
			ctx.runMutation(components.betterAuth.adapter.deleteOne, {
				input: {
					model: "session",
					where: [{ field: "_id", value: s.sessionId }],
				},
			} as never),
		);
		await expect(
			s.owner.mutation(api.projects.remove, { projectId: s.projectId }),
		).rejects.toThrow(stepUpRefused);
	});
});
