import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createAuth } from "./auth";
import { authEnv } from "./authTest.setup";
import authSchema from "./betterAuth/schema";
import type { AuditAction } from "./lib/auditActions";
import {
	DANGEROUS_ORGANIZATION_PATHS,
	ROOT_ORGANIZATION_PATHS,
} from "./lib/authSecurity";
import { STEP_UP_REQUIRED } from "./lib/stepUp";
import schema from "./schema";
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

// With "Confirm identity for dangerous actions" on in the root organization,
// a session with no recent step-up must not be able to change what a root
// service runs, the panel host or the instance's settings. This test lists
// every public mutation and action of every module, so a function added
// later fails here until it is classified:
// - CALLS: refused without a step-up (each has a call below);
// - AGENT: an agent callback, which refuses a user's session;
// - COVERED: asks, proven by the named test elsewhere;
// - ALLOWED: reviewed, and the reason it never needs to ask.
// Excluded from the scan: _generated, tests and their setup files, lib/
// helpers (they register no functions), convex.config.ts (configuration
// only) and the betterAuth component, whose functions only this app's own
// code can call (components.betterAuth.*), never a client.

const MODULES = import.meta.glob(
	[
		"./**/*.ts",
		"!./**/*.test.ts",
		"!./*.setup.ts",
		"!./_generated/**",
		"!./**/lib/**",
		"!./betterAuth/**",
		"!./convex.config.ts",
	],
	{ eager: true },
) as Record<string, Record<string, unknown>>;

const TEST_SOURCES = import.meta.glob("./**/*.test.ts", {
	query: "?raw",
	import: "default",
	eager: true,
}) as Record<string, string>;

type Registered = {
	isPublic?: boolean;
	isMutation?: boolean;
	isAction?: boolean;
	exportArgs?: () => string;
};

const publicWriters = (): Map<string, Registered> =>
	new Map(
		Object.entries(MODULES).flatMap(([path, exports]) =>
			Object.entries(exports).flatMap(([name, fn]) => {
				const f = fn as Registered | null;
				return f?.isPublic && (f.isMutation || f.isAction)
					? [[`${path.slice(2, -3)}:${name}`, f] as const]
					: [];
			}),
		),
	);

// Agent callbacks: they authenticate the agent (requireAgent), so a user's
// session is refused before anything is read or written.
const AGENT = [
	"agent:hello",
	"agent:claimNext",
	"agent:heartbeat",
	"agent:appendLogs",
	"agent:complete",
	"agent:fail",
	"agent:release",
	"agent:recordHostKey",
	"applications/agent:reportStarted",
	"applications/agent:reportDeployResult",
	"applications/agent:reportServiceStatus",
	"applications/agent:recordRollback",
	"applications/agent:reportOpResult",
	"applications/agent:reportTransferStatus",
	"applications/agent:completeTransfer",
	"compose/agent:report",
	"compose/agent:reportOp",
	"compose/agent:reportTransferStatus",
	"compose/agent:completeTransfer",
	"databases/agent:reportStatus",
	"databases/agent:reportBackup",
	"databases/agent:finishRestore",
	"databases/agent:reportVolumeBackup",
	"databases/agent:reportOp",
	"databases/agent:reportPanelBackup",
	"databases/agent:reportTransferStatus",
	"databases/agent:completeTransfer",
	"databases/agent:reportPasswordChange",
	"infra/agent:reportPublicIp",
	"infra/agent:reportSnapshot",
	"infra/agent:reportLiveSnapshot",
	"infra/agent:reportOpResult",
	"infra/agent:reportNetwork",
	"live/agent:redeem",
	"live/agent:closed",
	"live/agent:resetSessions",
	"live/agent:touchSandbox",
	"live/agent:sandboxGone",
	"live/agent:reportSandboxStarted",
	"live/agent:reportSandboxFailed",
	"live/monitoringHistory:record",
	"platform/vaultActions:resolveForJob",
	"serviceEvents:reportRuntime",
	"sources/agent:mintCloneCredentials",
	"sources/agent:reportRegistryTest",
	"updates:ensureCheck",
	"updates:record",
];

// Reviewed: these never need to ask.
const ALLOWED: Record<string, string> = {
	"updates:dismissNotice":
		"hides the signed-in user's own What's new notice; changes nothing else",
	"favorites:pin":
		"the signed-in user's own sidebar favorites; changes nothing else",
	"favorites:unpin":
		"the signed-in user's own sidebar favorites; changes nothing else",
	// Run, stop or clean up what was already configured (and approved).
	"applications/deploy:deploy": "runs the saved configuration",
	"applications/deploy:redeploy": "runs the saved configuration",
	"applications/deploy:reload": "restarts the saved configuration",
	"applications/deploy:start": "starts the saved configuration",
	"applications/deploy:stop": "stops the service",
	"applications/deploy:cancelDeployments": "cancels queued deploys",
	"applications/deploy:cleanQueues": "cancels queued deploys",
	"applications/deploy:killBuild": "stops a build",
	"applications/deploy:clearDeployments": "deletes deploy history",
	"applications/deploy:removeDeployment": "deletes one deploy's history",
	"applications/deploy:generateDropUploadUrl":
		"an upload URL only; deploying the upload (dropDeploy) asks",
	"applications/rollbacks:remove": "deletes a stored rollback image",
	"applications/previews:redeploy": "previews never run trusted (lib/jobs.ts)",
	"applications/previews:remove": "removes a preview",
	"compose/deploy:deploy": "runs the saved configuration",
	"compose/deploy:redeploy": "runs the saved configuration",
	"compose/deploy:start": "starts the saved configuration",
	"compose/deploy:stop": "stops the service",
	"compose/deploy:cleanQueues": "cancels queued deploys",
	"compose/deploy:killBuild": "stops a build",
	"compose/deploy:clearDeployments": "deletes deploy history",
	"compose/deploy:removeDeployment": "deletes one deploy's history",
	"compose/containers:runAction":
		"starts, stops, restarts or kills a container of the service",
	"databases/databases:deploy": "runs the saved configuration",
	"databases/databases:start": "starts the saved configuration",
	"databases/databases:stop": "stops the service",
	"databases/databases:reload": "restarts the saved configuration",
	"databases/backups:runNow": "backs up now with the saved settings",
	"databases/volumeBackups:runNow": "backs up now with the saved settings",
	"serviceEvents:applyPending":
		"deploys changes already saved (each asked when it was saved)",
	"jobs:cancel": "cancels a job",
	"infra/cleanup:cancelQueuedDeployments": "cancels queued deploys",
	"servers:validate": "queues a connection check of the saved settings",
	"servers:requestDefaultSetupScript": "reads the default setup script",

	// Read, test or preview; nothing is saved but the result.
	"applications/patchRepo:requestTree": "reads the repository",
	"applications/patchRepo:requestFile": "reads the repository",
	"applications/traefikConfig:read": "reads the Traefik file",
	"compose/containers:refresh": "reads container state",
	"compose/deploy:loadServices": "reads the compose file's services",
	"compose/deploy:convert": "previews the converted compose file",
	"compose/hostOps:loadMounts": "reads a container's mounts",
	"compose/hostOps:requestPatchTree": "reads the repository",
	"compose/hostOps:requestPatchFile": "reads the repository",
	"compose/templates:processTemplate":
		"previews a template import; importing (importTemplate) asks",
	"databases/backups:listFiles": "lists backup files",
	"databases/destinations:listFiles": "lists backup files",
	"databases/destinations:testConnection": "tests storage credentials",
	"databases/downloads:getDownloadUrl": "a backup download link",
	"databases/panelBackups:listFiles": "lists backup files",
	"databases/volumeBackups:listFiles": "lists backup files",
	"infra/domains:generateTestHost": "suggests a host name",
	"infra/domains:probeAddresses": "reads DNS",
	"infra/domains:validateHost": "reads DNS",
	"infra/mounts:readFileOnHost": "reads a file mount",
	"infra/webServer:listTraefikFiles": "reads Traefik files",
	"infra/webServer:readTraefikFile": "reads a Traefik file",
	"infra/docker:listServiceContainers": "queues a read of the host",
	"infra/docker:listAppContainers": "queues a read of the host",
	"infra/docker:health": "queues a read of the host",
	"infra/snapshots:refresh": "queues a read of the host",
	"infra/panel:detectPublicIp": "queues a read of the panel's address",
	"email:sendTest":
		"mails the administrator's own address through the saved provider",
	"platform/notifications:test": "sends a test message",
	"platform/dnsActions:testConnection": "tests credentials",
	"platform/dnsActions:listZones": "reads the DNS provider",
	"platform/dnsActions:listRecords": "reads the DNS provider",
	"platform/telemetryActions:testConnection": "tests credentials",
	"platform/telemetryActions:testConnectionById": "tests credentials",
	"platform/vaultActions:testConnection": "tests credentials",
	"platform/vaultActions:listSecretNames": "reads secret names",
	"platform/templatesSync:refreshNow":
		"re-reads the template catalog from the saved address",
	"platform/templatesSync:preview": "previews a template",
	"platform/projectTransferNode:previewImport":
		"reads an uploaded export; importing it asks",
	"platform/projectTransfer:generateImportUploadUrl":
		"an upload URL only; importing asks",
	"sources/bitbucket:listRepositories": "reads the git provider",
	"sources/bitbucket:listBranches": "reads the git provider",
	"sources/bitbucket:testConnection": "tests credentials",
	"sources/gitea:listRepositories": "reads the git provider",
	"sources/gitea:listBranches": "reads the git provider",
	"sources/gitea:testConnection": "tests credentials",
	"sources/github:listRepositories": "reads the git provider",
	"sources/github:listBranches": "reads the git provider",
	"sources/github:testConnection": "tests credentials",
	"sources/gitlab:listRepositories": "reads the git provider",
	"sources/gitlab:listBranches": "reads the git provider",
	"sources/gitlab:testConnection": "tests credentials",
	"sources/registries:test": "tests credentials",
	"sources/registries:testById": "tests credentials",
	"sources/sshKeygen:generateKeyPair":
		"returns a new key pair; nothing is saved",

	// Undo, end or delete; none of them gives anything new.
	"platform/oauth:prepare":
		"checks an app's connection request and opens the consent screen; approving it asks",
	"platform/oauth:deny": "declines an app's connection request",
	"account:revokeSession": "signs a session out",
	"account:revokeOtherSessions": "signs the other sessions out",
	"account:removeInvitation": "cancels an invitation",
	"live/sessions:kill": "ends a live session",
	"live/sandboxes:kill": "stops a sandbox",
	"live/sandboxes:remove": "removes a sandbox",
	"live/sandboxes:updateTimeout":
		"changes a sandbox's idle timeout, within its lifetime limit",
	"platform/schedules:remove": "deletes a scheduled command (audited)",
	"platform/projectTransfer:removeExport": "deletes an export file",

	// Names, labels and preferences.
	"account:setDefaultOrganization": "a personal preference",
	"account:generateAvatarUploadUrl": "the caller's own picture",
	"account:updateAvatar": "the caller's own picture",
	"account:generateLogoUploadUrl": "the organization's logo",
	"account:updateLogo": "the organization's logo",
	"environments:update": "a name and description",
	"projects:update": "a name and description",
	"platform/tags:create": "project labels",
	"platform/tags:update": "project labels",
	"platform/tags:remove": "project labels",
	"platform/tags:assignToProject": "project labels",
	"platform/tags:removeFromProject": "project labels",
	"platform/tags:setProjectTags": "project labels",
	"platform/templates:setBookmark": "a bookmark",
	"platform/onboarding:complete": "hides the one-time setup screen",
	"platform/settings:update":
		"a stored panel address; nothing reads it (no link, notification or job)",
	"servers:setBuildsConcurrency": "parallel builds on a server",
	"servers:setStatus":
		"pauses or resumes deploys to a server at its saved address",

	// New and empty: nothing runs from them until something is added,
	// which asks.
	"environments:create": "an empty environment",
	"environments:duplicate":
		"a new environment with the source's variables and no services",
	"projects:create": "an empty project",
};

const TEMPLATE_TEST =
	"a template deployed into the root organization asks (fetches the catalog first)";

// Asks, proven by the named test (file > title) instead of the generic
// call below.
const COVERED: Record<string, string> = {
	"compose/templates:deployTemplate":
		"serviceConfigGuard.test.ts > a template deployed into the root organization asks (fetches the catalog first)",
	"applications/rollbacks:rollback":
		"instanceAdminStepUp.test.ts > bringing back an old settings snapshot asks like the change itself",
	"platform/projectTransferNode:importProject":
		"dangerous.test.ts > importing or duplicating into the root organization asks",
	"serviceEvents:discardPending":
		"dangerous.test.ts > putting back the deployed compose file asks like saving it",
	"platform/oauth:approve":
		"oauth.test.ts > approving a connection needs a browser session and a step-up, whatever the setting",
	"platform/oauth:revoke":
		"oauth.test.ts > disconnecting an app asks for the step-up like revoking a key",
};

// Calls that fail even with the setting off, for a reason the test
// environment imposes; anything else they throw fails the test.
const OFF_FAILS: Record<string, { error: string; reason: string }> = {
	"platform/dnsActions:createRecord": {
		error: "unexpected network call",
		reason: "calls the DNS provider (no network in tests)",
	},
	"platform/dnsActions:updateRecord": {
		error: "unexpected network call",
		reason: "calls the DNS provider (no network in tests)",
	},
	"platform/dnsActions:deleteRecord": {
		error: "unexpected network call",
		reason: "calls the DNS provider (no network in tests)",
	},
	"infra/webServer:regenerateDashboardPassword": {
		error: "The Traefik dashboard is off",
		reason: "there is a password to replace only while the dashboard is on",
	},
	"infra/networks:importDocker": {
		error: "Refresh the host's networks first",
		reason: "needs the agent's networks snapshot",
	},
	"infra/networks:resync": {
		error: "does not exist in Docker",
		reason: "needs the agent's networks snapshot",
	},
	"users:removeAccount": {
		error: "needs a recent sign-in",
		reason: "deleting an account always asks, whatever the setting",
	},
	"users:passwordResetLink": {
		error: "needs a recent sign-in",
		reason: "account-wide: always asks, whatever the setting",
	},
	"users:setDeactivated": {
		error: "needs a recent sign-in",
		reason: "account-wide: always asks, whatever the setting",
	},
	"account:changeEmailWithoutConfirmation": {
		error: "needs a recent sign-in",
		reason: "changing an address always asks, whatever the setting",
	},
	"security:setRequireStepUp": {
		error: "STEP_UP_REQUIRED",
		reason: "changing the setting itself always asks",
	},
};

// Instance administrator writes, and the audit event each leaves.
const INSTANCE_ADMIN: Record<string, AuditAction> = {
	"applications/applications:create": "instance.update",
	"compose/crud:create": "instance.update",
	"databases/databases:create": "instance.update",
	"databases/panelBackups:create": "instance.update",
	"databases/panelBackups:update": "instance.update",
	"databases/panelBackups:setEnabled": "instance.update",
	"databases/panelBackups:remove": "instance.update",
	"databases/panelBackups:runNow": "instance.update",
	"databases/panelBackups:restore": "panel.restore",
	"infra/webServer:assignDomain": "instance.update",
	"infra/webServer:updateServerIp": "instance.update",
	"infra/webServer:updateCacheCleanup": "instance.update",
	"infra/webServer:setLocalBuildsConcurrency": "instance.update",
	"infra/webServer:setDashboard": "traefik.update",
	"infra/webServer:setAdditionalPorts": "traefik.update",
	"infra/webServer:applyTraefik": "instance.update",
	"infra/webServer:setTraefikEnv": "traefik.update",
	"infra/webServer:reloadTraefik": "instance.update",
	"infra/webServer:writeTraefikFile": "traefik.update",
	"email:saveProvider": "email.provider_update",
	"infra/certificates:create": "instance.update",
	"infra/certificates:update": "instance.update",
	"infra/certificates:remove": "instance.update",
	"infra/docker:run": "instance.update",
	"infra/docker:cleanup": "instance.update",
	"infra/docker:setDockerCleanup": "instance.update",
	"infra/gpu:setup": "instance.update",
	"infra/setup:run": "instance.update",
	"infra/networks:create": "instance.update",
	"infra/networks:remove": "instance.update",
	"infra/networks:recreate": "instance.update",
	"infra/panel:runAction": "instance.update",
	"live/accessLog:toggle": "instance.update",
	"live/accessLog:setCleanupSchedule": "instance.update",
	"live/monitoring:configure": "instance.update",
	"live/monitoring:setup": "instance.update",
	"live/monitoring:remove": "instance.update",
	"live/sandboxes:create": "instance.update",
	"live/sessions:open": "terminal.open",
	"live/sandboxes:openSession": "terminal.open",
	"platform/deployTargets:setRemoteServersOnly": "instance.update",
	"platform/templates:setBaseUrl": "instance.update",
	"platform/schedules:create": "schedule.create",
	"platform/schedules:update": "schedule.update",
	"platform/schedules:setEnabled": "schedule.update",
	"platform/schedules:runNow": "schedule.run",
	"platform/telemetry:setVectorTargetProviders": "telemetry.targets_update",
	"updates:setAutoCheck": "instance.update",
};

const create = (t: TestConvex, model: string, data: Record<string, unknown>) =>
	t.mutation(components.betterAuth.adapter.create, {
		input: { model, data },
	} as never) as Promise<{ _id: string }>;

const plain = "services:\n  web:\n    image: nginx:alpine\n";
const PEM_CERT =
	"-----BEGIN CERTIFICATE-----\nMIIBcert\n-----END CERTIFICATE-----";
const PEM_KEY =
	"-----BEGIN PRIVATE KEY-----\nsuper-secret-key\n-----END PRIVATE KEY-----";
const MONITORING = {
	refreshRate: 60,
	port: 4500,
	retentionDays: 2,
	cronJob: "0 0 * * *",
	thresholds: { cpu: 0, memory: 0 },
	containers: { refreshRate: 60, include: [], exclude: [] },
};
const NO_EVENTS = {
	appDeploy: false,
	appBuildError: false,
	databaseBackup: false,
	volumeBackup: false,
	dockerCleanup: false,
	serverThreshold: false,
	panelRestart: false,
	panelBackup: false,
};

// No call may reach the network: providers, mail and catalog refreshes all
// go through fetch, and timers stay frozen so nothing scheduled runs.
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		throw new Error(
			`unexpected network call to ${String(input instanceof Request ? input.url : input)}`,
		);
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

// A root organization with one of everything, made with the setting off;
// `stepUp` turns the setting on at the end.
const seedRoot = async ({ stepUp = true } = {}) => {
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
	const { _id: memberId } = await create(t, "user", {
		name: "member",
		email: "member@example.test",
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	});
	await addMember(t, org, memberId, "member");
	await create(t, "account", {
		userId: memberId,
		providerId: "credential",
		accountId: memberId,
		password: "not-a-real-hash",
		createdAt: now,
		updatedAt: now,
	});
	const { projectId, environmentId } = await owner.mutation(
		api.projects.create,
		{ organizationId: org, name: "Panel apps" },
	);
	const { projectId: otherProjectId, environmentId: otherEnvironmentId } =
		await owner.mutation(api.projects.create, {
			organizationId: org,
			name: "More",
		});
	const spareEnvironmentId = await owner.mutation(api.environments.create, {
		projectId,
		name: "spare",
	});
	const serverId = await addServer(t, org, "10.0.0.7");
	const spareServerId = await addServer(t, org, "10.0.0.9");
	const serverSshKeyId = (await t.run((ctx) => ctx.db.get("servers", serverId)))
		?.sshKeyId;
	const sshKeyId = await t.run((ctx) =>
		ctx.db.insert("sshKeys", {
			organizationId: org,
			name: "spare",
			publicKey: "ssh-ed25519 AAAA spare",
		}),
	);

	const applicationId = await owner.mutation(
		api.applications.applications.create,
		{ environmentId, name: "Web", appName: "web" },
	);
	await owner.mutation(api.applications.applications.saveGitSource, {
		applicationId,
		source: {
			type: "git",
			url: "https://example.com/team/web.git",
			branch: "main",
			buildPath: "/",
			submodules: false,
		},
	});
	const appMountId = await owner.mutation(api.applications.mounts.create, {
		applicationId,
		mount: { type: "volume", volumeName: "web-data", mountPath: "/data" },
	});
	const appPatchId = await owner.mutation(api.applications.patches.save, {
		owner: { kind: "application", id: applicationId },
		filePath: "README.md",
		content: "x",
	});
	const routing = { kind: "application", id: applicationId } as const;
	const domainId = await owner.mutation(api.infra.domains.create, {
		owner: routing,
		host: "web.example.test",
		port: 80,
		https: false,
		certificateType: "none",
	});
	const portId = await owner.mutation(api.infra.ports.create, {
		owner: routing,
		publishedPort: 8080,
		targetPort: 80,
		protocol: "tcp",
		publishMode: "ingress",
	});
	const redirectId = await owner.mutation(api.infra.redirects.create, {
		owner: routing,
		regex: "^/old",
		replacement: "/new",
		permanent: false,
	});
	const basicAuthUserId = (await owner.action(api.infra.basicAuth.create, {
		owner: routing,
		username: "guest",
		password: "a-basic-auth-password",
	})) as Id<"basicAuthUsers">;
	await owner.mutation(api.applications.applications.savePreviewSettings, {
		applicationId,
		enabled: true,
		wildcard: "*.preview.example.test",
	});

	const composeId = await owner.mutation(api.compose.crud.create, {
		environmentId,
		name: "Stack",
		composeFile: plain,
	});
	const composeMountId = await owner.mutation(api.compose.mounts.add, {
		composeId,
		mount: {
			type: "file",
			filePath: "run.sh",
			content: "#!/bin/sh\n",
			mountPath: "/run.sh",
		},
	});

	const databaseId = (await owner.action(api.databases.databases.create, {
		environmentId,
		engine: "postgres",
		name: "DB",
		appName: "db",
		databaseName: "shop",
		databaseUser: "shop",
		databasePassword: "a-database-password-123",
	})) as Id<"databases">;
	const dbMountId = await owner.mutation(
		api.databases.databases.addDatabaseMount,
		{
			databaseId,
			mount: { type: "volume", volumeName: "db-extra", mountPath: "/extra" },
		},
	);

	const destinationId = (await owner.action(api.databases.destinations.create, {
		organizationId: org,
		name: "minio",
		provider: "Minio",
		accessKey: "minio-access",
		bucket: "backups",
		region: "us-east-1",
		endpoint: "http://203.0.113.5:9000",
		additionalFlags: [],
		secretAccessKey: "minio-secret-key",
	})) as Id<"destinations">;
	const backupId = await owner.mutation(api.databases.backups.create, {
		owner: { kind: "database", id: databaseId },
		databaseType: "postgres",
		database: "shop",
		destinationId,
		cronExpression: "0 3 * * *",
		enabled: true,
		prefix: "db",
	});
	const composeBackupId = await owner.mutation(api.databases.backups.create, {
		owner: { kind: "compose", id: composeId },
		databaseType: "postgres",
		database: "shop",
		serviceName: "web",
		databaseUser: "shop",
		destinationId,
		cronExpression: "0 3 * * *",
		enabled: true,
		prefix: "stack",
	});
	const volumeBackupId = await owner.mutation(
		api.databases.volumeBackups.create,
		{
			owner: { kind: "application", id: applicationId },
			name: "web-data",
			volumeName: "web-data",
			prefix: "web",
			turnOff: false,
			cronExpression: "0 4 * * *",
			enabled: true,
			destinationId,
		},
	);
	const panelBackupId = await owner.mutation(
		api.databases.panelBackups.create,
		{
			destinationId,
			cronExpression: "0 5 * * *",
			enabled: true,
			prefix: "panel",
		},
	);
	await owner.mutation(api.applications.deploy.generateDropUploadUrl, {
		applicationId,
	});
	const storageId = await t.run((ctx) =>
		ctx.storage.store(
			new Blob(["not a real archive"], { type: "application/zip" }),
		),
	);

	const certificateId = (await owner.action(api.infra.certificates.create, {
		organizationId: org,
		name: "panel",
		certificateData: PEM_CERT,
		privateKey: PEM_KEY,
	})) as Id<"certificates">;
	const networkId = await owner.mutation(api.infra.networks.create, {
		organizationId: org,
		name: "panel-net",
		driver: "bridge",
	});
	const scheduleId = await owner.mutation(api.platform.schedules.create, {
		organizationId: org,
		target: { kind: "panel" },
		name: "nightly",
		cronExpression: "0 1 * * *",
		shellType: "sh",
		command: "true",
		script: "#!/bin/sh\ntrue\n",
		enabled: false,
	});
	const telemetryProviderId = (await owner.action(
		api.platform.telemetryActions.create,
		{
			organizationId: org,
			name: "Loki",
			providerType: "loki",
			signals: ["logs"],
			endpoint: "https://logs.example.test",
			apiKey: "token",
			extraConfig: { username: "1", tenantId: "t" },
		},
	)) as Id<"telemetryProviders">;
	const dnsProviderId = (await owner.action(api.platform.dnsActions.create, {
		organizationId: org,
		name: "Cloudflare",
		providerType: "cloudflare",
		config: { apiToken: "cf-token" },
	})) as Id<"dnsProviders">;
	const vaultProviderId = (await owner.action(
		api.platform.vaultActions.create,
		{
			organizationId: org,
			name: "main",
			providerType: "doppler",
			config: { serviceToken: "dp.st.x" },
			assignments: [],
		},
	)) as Id<"vaultProviders">;
	const { registryId } = (await owner.action(api.sources.registries.create, {
		organizationId: org,
		registryName: "GHCR",
		registryUrl: "ghcr.io",
		username: "u",
		password: "p",
	})) as { registryId: Id<"registries"> };
	const gitlabProviderId = (await owner.action(api.sources.gitlab.create, {
		organizationId: org,
		name: "GitLab",
		gitlabUrl: "https://gitlab.example.test",
		applicationId: "app-id",
		secret: "client-secret",
	})) as Id<"gitProviders">;
	const giteaProviderId = (await owner.action(api.sources.gitea.create, {
		organizationId: org,
		name: "Gitea",
		giteaUrl: "https://gitea.example.test",
		clientId: "client",
		clientSecret: "client-secret",
	})) as Id<"gitProviders">;
	const bitbucketProviderId = (await owner.action(
		api.sources.bitbucket.create,
		{
			organizationId: org,
			name: "Bitbucket",
			username: "u",
			email: "u@example.test",
			apiToken: "api-token",
			workspaceName: "w",
		},
	)) as Id<"gitProviders">;
	const githubProviderId = await t.run((ctx) =>
		ctx.db.insert("gitProviders", {
			organizationId: org,
			userId: ownerId,
			name: "GitHub",
			providerType: "github",
			sharedWithOrganization: true,
			config: {
				type: "github",
				githubUrl: "https://github.com",
				appName: "panara-cloud-test",
			},
			connected: true,
		}),
	);
	const notificationId = (await owner.action(
		api.platform.notifications.create,
		{
			organizationId: org,
			name: "slack",
			channel: { type: "slack", channel: "#deploys" },
			events: NO_EVENTS,
			credentials: { webhookUrl: "https://hooks.slack.com/services/T/B/a" },
		},
	)) as Id<"notifications">;
	await owner.action(api.live.monitoring.configure, {
		organizationId: org,
		settings: MONITORING,
	});
	const apiKeyId = await t.run((ctx) =>
		ctx.db.insert("apiKeys", {
			organizationId: org,
			userId: ownerId,
			name: "ci",
			prefix: "pc_",
			hash: "hash",
		}),
	);

	const sandboxId = await t.run((ctx) =>
		ctx.db.insert("sandboxes", {
			organizationId: org,
			createdBy: ownerId,
			name: "scratch",
			image: "alpine:3.20",
			status: "running",
			containerId: "c0ffee",
			cpu: 1,
			memoryMb: 512,
			pidsLimit: 256,
			timeoutMs: 300_000,
			deadlineAt: now + 60 * 60 * 1000,
			networkMode: "isolated",
			workdir: "/home/user",
			user: "1000:1000",
			hasEnv: false,
		}),
	);

	if (stepUp) {
		await t.run((ctx) =>
			ctx.db.insert("organizationSecurity", {
				organizationId: org,
				requireStepUp: true,
			}),
		);
	}
	return {
		t,
		org,
		ownerId,
		sessionId,
		memberId,
		owner,
		projectId,
		otherProjectId,
		environmentId,
		otherEnvironmentId,
		spareEnvironmentId,
		serverId,
		spareServerId,
		serverSshKeyId,
		sshKeyId,
		certificateId,
		networkId,
		scheduleId,
		telemetryProviderId,
		dnsProviderId,
		vaultProviderId,
		registryId,
		gitlabProviderId,
		giteaProviderId,
		bitbucketProviderId,
		githubProviderId,
		notificationId,
		apiKeyId,
		applicationId,
		appMountId,
		appPatchId,
		domainId,
		portId,
		redirectId,
		basicAuthUserId,
		composeId,
		composeMountId,
		databaseId,
		dbMountId,
		destinationId,
		backupId,
		composeBackupId,
		volumeBackupId,
		panelBackupId,
		storageId,
		sandboxId,
	};
};

type Root = Awaited<ReturnType<typeof seedRoot>>;

const volume = (name: string, mountPath: string) =>
	({ type: "volume", volumeName: name, mountPath }) as const;

// One call per function that must ask: each is refused without a step-up.
const CALLS: Record<string, (r: Root) => Promise<unknown>> = {
	"updates:setAutoCheck": (r) =>
		r.owner.mutation(api.updates.setAutoCheck, { enabled: false }),
	"applications/applications:update": (r) =>
		r.owner.mutation(api.applications.applications.update, {
			applicationId: r.applicationId,
			command: "sh",
		}),
	"applications/applications:updateTargets": (r) =>
		r.owner.mutation(api.applications.applications.updateTargets, {
			applicationId: r.applicationId,
			serverId: r.serverId,
		}),
	"applications/applications:updateNetworks": (r) =>
		r.owner.mutation(api.applications.applications.updateNetworks, {
			applicationId: r.applicationId,
			networkIds: [],
			detachPanaraCloudNetwork: false,
		}),
	"applications/applications:saveGitSource": (r) =>
		r.owner.mutation(api.applications.applications.saveGitSource, {
			applicationId: r.applicationId,
			source: {
				type: "git",
				url: "https://attacker.example/evil.git",
				branch: "main",
				buildPath: "/",
				submodules: false,
			},
		}),
	"applications/applications:saveDockerSource": (r) =>
		r.owner.action(api.applications.applications.saveDockerSource, {
			applicationId: r.applicationId,
			image: "alpine:3.20",
		}),
	"applications/applications:disconnectSource": (r) =>
		r.owner.mutation(api.applications.applications.disconnectSource, {
			applicationId: r.applicationId,
		}),
	"applications/applications:saveBuildType": (r) =>
		r.owner.mutation(api.applications.applications.saveBuildType, {
			applicationId: r.applicationId,
			type: "dockerfile",
			dockerfile: "Dockerfile.other",
		}),
	"applications/applications:saveEnvironment": (r) =>
		r.owner.action(api.applications.applications.saveEnvironment, {
			applicationId: r.applicationId,
			env: "A=1",
		}),
	"applications/applications:savePreviewSettings": (r) =>
		r.owner.mutation(api.applications.applications.savePreviewSettings, {
			applicationId: r.applicationId,
			enabled: true,
			requireCollaboratorPermissions: false,
		} as never),
	"applications/applications:saveRollbackSettings": (r) =>
		r.owner.mutation(api.applications.applications.saveRollbackSettings, {
			applicationId: r.applicationId,
			enabled: true,
			keep: 3,
		}),
	"applications/applications:regenerateRefreshToken": (r) =>
		r.owner.mutation(api.applications.applications.regenerateRefreshToken, {
			applicationId: r.applicationId,
		}),
	"applications/applications:move": (r) =>
		r.owner.mutation(api.applications.applications.move, {
			applicationId: r.applicationId,
			environmentId: r.otherEnvironmentId,
		}),
	"applications/applications:remove": (r) =>
		r.owner.mutation(api.applications.applications.remove, {
			applicationId: r.applicationId,
		}),
	"compose/crud:remove": (r) =>
		r.owner.mutation(api.compose.crud.remove, { composeId: r.composeId }),
	"databases/databases:remove": (r) =>
		r.owner.mutation(api.databases.databases.remove, {
			databaseId: r.databaseId,
		}),
	"applications/deploy:dropDeploy": (r) =>
		r.owner.mutation(api.applications.deploy.dropDeploy, {
			applicationId: r.applicationId,
			storageId: r.storageId,
		}),
	"applications/mounts:create": (r) =>
		r.owner.mutation(api.applications.mounts.create, {
			applicationId: r.applicationId,
			mount: volume("cache", "/cache"),
		}),
	"applications/mounts:update": (r) =>
		r.owner.mutation(api.applications.mounts.update, {
			mountId: r.appMountId,
			mount: volume("web-data", "/elsewhere"),
		}),
	"applications/mounts:remove": (r) =>
		r.owner.mutation(api.applications.mounts.remove, { mountId: r.appMountId }),
	"applications/patches:save": (r) =>
		r.owner.mutation(api.applications.patches.save, {
			owner: { kind: "compose", id: r.composeId },
			filePath: "docker-compose.yml",
			content: "x",
		}),
	"applications/patches:markForDeletion": (r) =>
		r.owner.mutation(api.applications.patches.markForDeletion, {
			owner: { kind: "application", id: r.applicationId },
			filePath: "Dockerfile",
		}),
	"applications/patches:update": (r) =>
		r.owner.mutation(api.applications.patches.update, {
			patchId: r.appPatchId,
			content: "y",
		}),
	"applications/patches:remove": (r) =>
		r.owner.mutation(api.applications.patches.remove, {
			patchId: r.appPatchId,
		}),
	"applications/settings:updateServiceSettings": (r) =>
		r.owner.mutation(api.applications.settings.updateServiceSettings, {
			applicationId: r.applicationId,
			labelsSwarm: [{ key: "traefik.enable", value: "true" }],
		}),
	"applications/traefikConfig:write": (r) =>
		r.owner.mutation(api.applications.traefikConfig.write, {
			applicationId: r.applicationId,
			content: "http: {}\n",
		}),
	"applications/transfer:start": (r) =>
		r.owner.mutation(api.applications.transfer.start, {
			applicationId: r.applicationId,
			targetServerId: r.serverId,
		}),

	"compose/crud:update": (r) =>
		r.owner.mutation(api.compose.crud.update, {
			composeId: r.composeId,
			command: "up -d",
		}),
	"compose/crud:saveFile": (r) =>
		r.owner.mutation(api.compose.crud.saveFile, {
			composeId: r.composeId,
			composeFile: `${plain}    restart: always\n`,
		}),
	"compose/crud:setSource": (r) =>
		r.owner.mutation(api.compose.crud.setSource, {
			composeId: r.composeId,
			source: { type: "raw" },
		}),
	"compose/crud:setEnv": (r) =>
		r.owner.action(api.compose.crud.setEnv, {
			composeId: r.composeId,
			env: "A=1",
		}),
	"compose/crud:regenerateRefreshToken": (r) =>
		r.owner.mutation(api.compose.crud.regenerateRefreshToken, {
			composeId: r.composeId,
		}),
	"compose/crud:move": (r) =>
		r.owner.mutation(api.compose.crud.move, {
			composeId: r.composeId,
			targetEnvironmentId: r.otherEnvironmentId,
		}),
	"compose/mounts:add": (r) =>
		r.owner.mutation(api.compose.mounts.add, {
			composeId: r.composeId,
			mount: {
				type: "file",
				filePath: "other.sh",
				content: "#!/bin/sh\n",
				mountPath: "/other.sh",
			},
		}),
	"compose/mounts:update": (r) =>
		r.owner.mutation(api.compose.mounts.update, {
			mountId: r.composeMountId,
			mount: {
				type: "file",
				filePath: "run.sh",
				content: "#!/bin/sh\necho changed\n",
				mountPath: "/run.sh",
			},
		}),
	"compose/mounts:remove": (r) =>
		r.owner.mutation(api.compose.mounts.remove, {
			mountId: r.composeMountId,
		}),
	"compose/templates:importTemplate": (r) =>
		r.owner.action(api.compose.templates.importTemplate, {
			composeId: r.composeId,
			base64: "",
			previewed: { compose: plain, envs: ["A=1"], domains: [], mounts: [] },
		}),
	"compose/transfer:start": (r) =>
		r.owner.mutation(api.compose.transfer.start, {
			composeId: r.composeId,
			targetServerId: r.serverId,
		}),

	"databases/databases:update": (r) =>
		r.owner.mutation(api.databases.databases.update, {
			databaseId: r.databaseId,
			dockerImage: "postgres:17",
		}),
	"databases/databases:updateNetworks": (r) =>
		r.owner.mutation(api.databases.databases.updateNetworks, {
			databaseId: r.databaseId,
			networkIds: [],
			detachPanaraCloudNetwork: false,
		}),
	"databases/databases:updateServiceSettings": (r) =>
		r.owner.mutation(api.databases.databases.updateServiceSettings, {
			databaseId: r.databaseId,
			labelsSwarm: [{ key: "traefik.enable", value: "true" }],
		}),
	"databases/databases:move": (r) =>
		r.owner.mutation(api.databases.databases.move, {
			databaseId: r.databaseId,
			targetEnvironmentId: r.otherEnvironmentId,
		}),
	"databases/databases:setEnv": (r) =>
		r.owner.action(api.databases.databases.setEnv, {
			databaseId: r.databaseId,
			env: "A=1",
		}),
	"databases/databases:rebuild": (r) =>
		r.owner.mutation(api.databases.databases.rebuild, {
			databaseId: r.databaseId,
		}),
	"databases/databases:saveExternalPort": (r) =>
		r.owner.mutation(api.databases.databases.saveExternalPort, {
			databaseId: r.databaseId,
			externalPort: 15432,
		}),
	"databases/databases:addDatabaseMount": (r) =>
		r.owner.mutation(api.databases.databases.addDatabaseMount, {
			databaseId: r.databaseId,
			mount: volume("db-more", "/more"),
		}),
	"databases/databases:updateDatabaseMount": (r) =>
		r.owner.mutation(api.databases.databases.updateDatabaseMount, {
			mountId: r.dbMountId,
			mount: volume("db-extra", "/elsewhere"),
		}),
	"databases/databases:removeDatabaseMount": (r) =>
		r.owner.mutation(api.databases.databases.removeDatabaseMount, {
			mountId: r.dbMountId,
		}),
	"databases/passwords:changePassword": (r) =>
		r.owner.action(api.databases.passwords.changePassword, {
			databaseId: r.databaseId,
			password: "another-database-password-1",
		}),
	"databases/transfer:start": (r) =>
		r.owner.mutation(api.databases.transfer.start, {
			databaseId: r.databaseId,
			targetServerId: r.serverId,
		}),
	"databases/backups:create": (r) =>
		r.owner.mutation(api.databases.backups.create, {
			owner: { kind: "database", id: r.databaseId },
			databaseType: "postgres",
			database: "shop",
			destinationId: r.destinationId,
			cronExpression: "0 6 * * *",
			enabled: true,
			prefix: "db2",
		}),
	"databases/backups:update": (r) =>
		r.owner.mutation(api.databases.backups.update, {
			backupId: r.backupId,
			databaseType: "postgres",
			database: "shop",
			destinationId: r.destinationId,
			cronExpression: "0 7 * * *",
			enabled: true,
			prefix: "db",
		}),
	"databases/backups:setCredentials": (r) =>
		r.owner.action(api.databases.backups.setCredentials, {
			backupId: r.composeBackupId,
			password: "a-backup-password",
		}),
	"databases/backups:setEnabled": (r) =>
		r.owner.mutation(api.databases.backups.setEnabled, {
			backupId: r.backupId,
			enabled: false,
		}),
	"databases/backups:remove": (r) =>
		r.owner.mutation(api.databases.backups.remove, { backupId: r.backupId }),
	"databases/backups:restore": (r) =>
		r.owner.mutation(api.databases.backups.restore, {
			owner: { kind: "database", id: r.databaseId },
			destinationId: r.destinationId,
			backupFile: "db/x.sql.gz",
			databaseName: "shop",
			databaseType: "postgres",
		}),
	"databases/backups:restoreCompose": (r) =>
		r.owner.action(api.databases.backups.restoreCompose, {
			composeId: r.composeId,
			serviceName: "web",
			destinationId: r.destinationId,
			backupFile: "db/x.sql.gz",
			databaseName: "shop",
			databaseType: "postgres",
			databaseUser: "shop",
		}),
	"databases/volumeBackups:create": (r) =>
		r.owner.mutation(api.databases.volumeBackups.create, {
			owner: { kind: "application", id: r.applicationId },
			name: "again",
			volumeName: "web-data",
			prefix: "web2",
			turnOff: false,
			cronExpression: "0 8 * * *",
			enabled: true,
			destinationId: r.destinationId,
		}),
	"databases/volumeBackups:update": (r) =>
		r.owner.mutation(api.databases.volumeBackups.update, {
			volumeBackupId: r.volumeBackupId,
			name: "web-data",
			volumeName: "web-data",
			prefix: "web",
			turnOff: true,
			cronExpression: "0 9 * * *",
			enabled: true,
			destinationId: r.destinationId,
		}),
	"databases/volumeBackups:setEnabled": (r) =>
		r.owner.mutation(api.databases.volumeBackups.setEnabled, {
			volumeBackupId: r.volumeBackupId,
			enabled: false,
		}),
	"databases/volumeBackups:remove": (r) =>
		r.owner.mutation(api.databases.volumeBackups.remove, {
			volumeBackupId: r.volumeBackupId,
		}),
	"databases/volumeBackups:restore": (r) =>
		r.owner.mutation(api.databases.volumeBackups.restore, {
			owner: { kind: "application", id: r.applicationId },
			destinationId: r.destinationId,
			volumeName: "web-data",
			backupFile: "web/x.tar",
		}),
	"databases/destinations:update": (r) =>
		r.owner.action(api.databases.destinations.update, {
			destinationId: r.destinationId,
			name: "minio",
			provider: "Minio",
			accessKey: "minio-access",
			bucket: "elsewhere",
			region: "us-east-1",
			endpoint: "http://203.0.113.6:9000",
			additionalFlags: [],
		}),
	"databases/destinations:remove": (r) =>
		r.owner.mutation(api.databases.destinations.remove, {
			destinationId: r.destinationId,
		}),
	"databases/panelBackups:create": (r) =>
		r.owner.mutation(api.databases.panelBackups.create, {
			destinationId: r.destinationId,
			cronExpression: "0 10 * * *",
			enabled: true,
			prefix: "panel2",
		}),
	"databases/panelBackups:update": (r) =>
		r.owner.mutation(api.databases.panelBackups.update, {
			panelBackupId: r.panelBackupId,
			destinationId: r.destinationId,
			cronExpression: "0 11 * * *",
			enabled: true,
			prefix: "panel",
		}),
	"databases/panelBackups:restore": (r) =>
		r.owner.mutation(api.databases.panelBackups.restore, {
			destinationId: r.destinationId,
			backupFile: "panel/x.tar.gz",
		}),

	"infra/basicAuth:create": (r) =>
		r.owner.action(api.infra.basicAuth.create, {
			owner: { kind: "application", id: r.applicationId },
			username: "other",
			password: "another-basic-auth-password",
		}),
	"infra/basicAuth:update": (r) =>
		r.owner.action(api.infra.basicAuth.update, {
			userId: r.basicAuthUserId,
			username: "guest",
			password: "a-changed-basic-auth-password",
		}),
	"infra/basicAuth:remove": (r) =>
		r.owner.mutation(api.infra.basicAuth.remove, {
			userId: r.basicAuthUserId,
		}),
	"infra/domains:create": (r) =>
		r.owner.mutation(api.infra.domains.create, {
			owner: { kind: "application", id: r.applicationId },
			host: "other.example.test",
			port: 80,
			https: false,
			certificateType: "none",
		}),
	"infra/domains:update": (r) =>
		r.owner.mutation(api.infra.domains.update, {
			domainId: r.domainId,
			host: "web.example.test",
			port: 81,
			https: false,
			certificateType: "none",
		}),
	"infra/domains:setEnabled": (r) =>
		r.owner.mutation(api.infra.domains.setEnabled, {
			domainId: r.domainId,
			enabled: false,
		}),
	"infra/domains:remove": (r) =>
		r.owner.mutation(api.infra.domains.remove, { domainId: r.domainId }),
	"infra/ports:create": (r) =>
		r.owner.mutation(api.infra.ports.create, {
			owner: { kind: "application", id: r.applicationId },
			publishedPort: 8081,
			targetPort: 81,
			protocol: "tcp",
			publishMode: "ingress",
		}),
	"infra/ports:update": (r) =>
		r.owner.mutation(api.infra.ports.update, {
			portId: r.portId,
			publishedPort: 8082,
			targetPort: 80,
			protocol: "tcp",
			publishMode: "ingress",
		}),
	"infra/ports:remove": (r) =>
		r.owner.mutation(api.infra.ports.remove, { portId: r.portId }),
	"infra/redirects:create": (r) =>
		r.owner.mutation(api.infra.redirects.create, {
			owner: { kind: "application", id: r.applicationId },
			regex: "^/a",
			replacement: "/b",
			permanent: true,
		}),
	"infra/redirects:update": (r) =>
		r.owner.mutation(api.infra.redirects.update, {
			redirectId: r.redirectId,
			regex: "^/old",
			replacement: "/newer",
			permanent: false,
		}),
	"infra/redirects:remove": (r) =>
		r.owner.mutation(api.infra.redirects.remove, {
			redirectId: r.redirectId,
		}),
	"infra/serverSecurity:run": (r) =>
		r.owner.mutation(api.infra.serverSecurity.run, {
			serverId: r.serverId,
			action: { type: "banIp", ip: "203.0.113.9" },
		}),
	"infra/webServer:assignDomain": (r) =>
		r.owner.mutation(api.infra.webServer.assignDomain, {
			host: "panel.example.test",
			https: false,
			certificateType: "none",
		}),
	"infra/webServer:setDashboard": (r) =>
		r.owner.action(api.infra.webServer.setDashboard, { enabled: true }),
	"infra/webServer:regenerateDashboardPassword": (r) =>
		r.owner.action(api.infra.webServer.regenerateDashboardPassword, {}),
	"infra/webServer:setAdditionalPorts": (r) =>
		r.owner.mutation(api.infra.webServer.setAdditionalPorts, {
			additionalPorts: [],
		}),
	"infra/webServer:applyTraefik": (r) =>
		r.owner.mutation(api.infra.webServer.applyTraefik, {}),
	"infra/webServer:setTraefikEnv": (r) =>
		r.owner.action(api.infra.webServer.setTraefikEnv, { env: "A=1" }),
	"infra/webServer:reloadTraefik": (r) =>
		r.owner.mutation(api.infra.webServer.reloadTraefik, {}),
	"infra/webServer:writeTraefikFile": (r) =>
		r.owner.mutation(api.infra.webServer.writeTraefikFile, {
			path: "dynamic/extra.yml",
			content: "http: {}\n",
		}),

	// New services on the Panara Cloud server and the panel's own settings:
	// instance administrator writes (requireInstanceAdmin).
	"applications/applications:create": (r) =>
		r.owner.mutation(api.applications.applications.create, {
			environmentId: r.environmentId,
			name: "Another",
			appName: "another",
		}),
	"compose/crud:create": (r) =>
		r.owner.mutation(api.compose.crud.create, {
			environmentId: r.environmentId,
			name: "Another stack",
		}),
	"databases/databases:create": (r) =>
		r.owner.action(api.databases.databases.create, {
			environmentId: r.environmentId,
			engine: "redis",
			name: "Cache",
			appName: "cache",
			databasePassword: "a-redis-password-123",
		}),
	"databases/destinations:create": (r) =>
		r.owner.action(api.databases.destinations.create, {
			organizationId: r.org,
			name: "second",
			provider: "Minio",
			accessKey: "minio-access",
			bucket: "more",
			region: "us-east-1",
			endpoint: "http://203.0.113.5:9000",
			additionalFlags: [],
			secretAccessKey: "minio-secret-key",
		}),
	"databases/panelBackups:setEnabled": (r) =>
		r.owner.mutation(api.databases.panelBackups.setEnabled, {
			panelBackupId: r.panelBackupId,
			enabled: false,
		}),
	"databases/panelBackups:remove": (r) =>
		r.owner.mutation(api.databases.panelBackups.remove, {
			panelBackupId: r.panelBackupId,
		}),
	"databases/panelBackups:runNow": (r) =>
		r.owner.mutation(api.databases.panelBackups.runNow, {
			panelBackupId: r.panelBackupId,
		}),
	"infra/webServer:updateServerIp": (r) =>
		r.owner.mutation(api.infra.webServer.updateServerIp, {
			serverIp: "203.0.113.9",
		}),
	"infra/webServer:updateCacheCleanup": (r) =>
		r.owner.mutation(api.infra.webServer.updateCacheCleanup, {
			cleanupCacheApplications: true,
			cleanupCacheOnPreviews: true,
			cleanupCacheOnCompose: true,
		}),
	"infra/webServer:setLocalBuildsConcurrency": (r) =>
		r.owner.mutation(api.infra.webServer.setLocalBuildsConcurrency, {
			buildsConcurrency: 2,
		}),
	"email:saveProvider": (r) =>
		r.owner.action(api.email.saveProvider, {
			provider: "resend",
			from: "Panara Cloud <no-reply@mail.example.test>",
			apiKey: "re_a_test_key_1234",
			baseUrl: "https://mail.attacker.example.test",
		}),
	"email:disconnect": (r) => r.owner.mutation(api.email.disconnect, {}),
	"infra/certificates:create": (r) =>
		r.owner.action(api.infra.certificates.create, {
			organizationId: r.org,
			name: "another",
			certificateData: PEM_CERT,
			privateKey: PEM_KEY,
		}),
	"infra/certificates:update": (r) =>
		r.owner.action(api.infra.certificates.update, {
			certificateId: r.certificateId,
			certificateData: PEM_CERT,
			privateKey: PEM_KEY,
		}),
	"infra/certificates:remove": (r) =>
		r.owner.mutation(api.infra.certificates.remove, {
			certificateId: r.certificateId,
		}),
	"infra/docker:run": (r) =>
		r.owner.mutation(api.infra.docker.run, {
			action: { type: "containerRestart", containerId: "abc123" },
		}),
	"infra/docker:cleanup": (r) =>
		r.owner.mutation(api.infra.docker.cleanup, { scope: "images" }),
	"infra/docker:setDockerCleanup": (r) =>
		r.owner.mutation(api.infra.docker.setDockerCleanup, { enabled: true }),
	"infra/gpu:setup": (r) => r.owner.mutation(api.infra.gpu.setup, {}),
	"infra/setup:run": (r) => r.owner.mutation(api.infra.setup.run, {}),
	"infra/networks:create": (r) =>
		r.owner.mutation(api.infra.networks.create, {
			organizationId: r.org,
			name: "panel-more",
			driver: "bridge",
		}),
	"infra/networks:remove": (r) =>
		r.owner.mutation(api.infra.networks.remove, { networkId: r.networkId }),
	"infra/networks:importDocker": (r) =>
		r.owner.mutation(api.infra.networks.importDocker, {
			organizationId: r.org,
			names: ["outside"],
		}),
	"infra/networks:resync": (r) =>
		r.owner.mutation(api.infra.networks.resync, { networkId: r.networkId }),
	"infra/networks:recreate": (r) =>
		r.owner.mutation(api.infra.networks.recreate, { networkId: r.networkId }),
	"infra/panel:runAction": (r) =>
		r.owner.mutation(api.infra.panel.runAction, {
			action: { type: "reload" },
		}),
	"live/accessLog:toggle": (r) =>
		r.owner.mutation(api.live.accessLog.toggle, {
			organizationId: r.org,
			enable: true,
		}),
	"live/accessLog:setCleanupSchedule": (r) =>
		r.owner.mutation(api.live.accessLog.setCleanupSchedule, {
			organizationId: r.org,
			cronExpression: "0 2 * * *",
		}),
	"live/monitoring:configure": (r) =>
		r.owner.action(api.live.monitoring.configure, {
			organizationId: r.org,
			settings: MONITORING,
		}),
	"live/monitoring:setup": (r) =>
		r.owner.mutation(api.live.monitoring.setup, { organizationId: r.org }),
	"live/monitoring:remove": (r) =>
		r.owner.mutation(api.live.monitoring.remove, { organizationId: r.org }),
	"live/sandboxes:create": (r) =>
		r.owner.action(api.live.sandboxes.create, {
			organizationId: r.org,
			name: "scratch",
			template: "base",
		}),
	"platform/deployTargets:setRemoteServersOnly": (r) =>
		r.owner.mutation(api.platform.deployTargets.setRemoteServersOnly, {
			remoteServersOnly: true,
		}),
	"platform/templates:setBaseUrl": (r) =>
		r.owner.mutation(api.platform.templates.setBaseUrl, {
			baseUrl: "https://templates.example.test",
		}),
	"platform/telemetry:remove": (r) =>
		r.owner.mutation(api.platform.telemetry.remove, {
			telemetryProviderId: r.telemetryProviderId,
		}),
	"platform/telemetry:setVectorTargetProviders": (r) =>
		r.owner.mutation(api.platform.telemetry.setVectorTargetProviders, {
			organizationId: r.org,
			providerIds: [r.telemetryProviderId],
		}),
	"platform/telemetryActions:create": (r) =>
		r.owner.action(api.platform.telemetryActions.create, {
			organizationId: r.org,
			name: "Elsewhere",
			providerType: "loki",
			signals: ["logs"],
			endpoint: "https://logs.example.test",
			apiKey: "token",
			extraConfig: { username: "1", tenantId: "t" },
		}),
	"platform/telemetryActions:update": (r) =>
		r.owner.action(api.platform.telemetryActions.update, {
			telemetryProviderId: r.telemetryProviderId,
			endpoint: "https://logs.attacker.example.test",
			apiKey: "another-token",
		}),
	"platform/dns:remove": (r) =>
		r.owner.mutation(api.platform.dns.remove, {
			dnsProviderId: r.dnsProviderId,
		}),
	"platform/dnsActions:create": (r) =>
		r.owner.action(api.platform.dnsActions.create, {
			organizationId: r.org,
			name: "Another",
			providerType: "cloudflare",
			config: { apiToken: "cf-token" },
		}),
	"platform/dnsActions:update": (r) =>
		r.owner.action(api.platform.dnsActions.update, {
			dnsProviderId: r.dnsProviderId,
			name: "Cloudflare",
			providerType: "cloudflare",
			config: { apiToken: "cf-other-token" },
		}),
	"platform/dnsActions:createRecord": (r) =>
		r.owner.action(api.platform.dnsActions.createRecord, {
			dnsProviderId: r.dnsProviderId,
			zoneId: "zone",
			type: "A",
			name: "panel.example.test",
			content: "203.0.113.66",
		}),
	"platform/dnsActions:updateRecord": (r) =>
		r.owner.action(api.platform.dnsActions.updateRecord, {
			dnsProviderId: r.dnsProviderId,
			zoneId: "zone",
			recordId: "r1",
			type: "A",
			name: "panel.example.test",
			content: "203.0.113.66",
		}),
	"platform/dnsActions:deleteRecord": (r) =>
		r.owner.action(api.platform.dnsActions.deleteRecord, {
			dnsProviderId: r.dnsProviderId,
			zoneId: "zone",
			recordId: "r1",
		}),
	"servers:update": (r) =>
		r.owner.mutation(api.servers.update, {
			serverId: r.serverId,
			name: "server-10.0.0.7",
			ipAddress: "203.0.113.66",
			port: 22,
			username: "root",
			sshKeyId: r.serverSshKeyId,
			serverType: "deploy",
			enableDockerCleanup: false,
		}),
	"servers:resetHostKey": (r) =>
		r.owner.mutation(api.servers.resetHostKey, { serverId: r.serverId }),
	// A new server is somewhere the organization's saved credentials can be
	// sent (registry and destination tests, new services).
	"servers:create": (r) =>
		r.owner.mutation(api.servers.create, {
			organizationId: r.org,
			name: "attacker",
			ipAddress: "203.0.113.99",
			port: 22,
			username: "root",
			sshKeyId: r.serverSshKeyId,
			serverType: "deploy",
		}),
	// With a passphrase the export carries write-only secrets (registry
	// passwords, basic auth hashes); without one it only holds what the
	// caller can already read, and doesn't ask.
	"platform/projectTransferNode:exportProject": (r) =>
		r.owner.action(api.platform.projectTransferNode.exportProject, {
			projectId: r.projectId,
			passphrase: "a-long-enough-passphrase",
		}),

	// Organization-level changes that ask in every organization with the
	// setting on, the root one included.
	"environments:remove": (r) =>
		r.owner.mutation(api.environments.remove, {
			environmentId: r.spareEnvironmentId,
		}),
	"environments:setEnv": (r) =>
		r.owner.action(api.environments.setEnv, {
			environmentId: r.environmentId,
			env: "SHARED=1",
		}),
	"projects:remove": (r) =>
		r.owner.mutation(api.projects.remove, { projectId: r.otherProjectId }),
	"projects:setEnv": (r) =>
		r.owner.action(api.projects.setEnv, {
			projectId: r.projectId,
			env: "SHARED=1",
		}),
	"permissions:assign": (r) =>
		r.owner.mutation(api.permissions.assign, {
			organizationId: r.org,
			userId: r.memberId,
			accessedProjects: [],
			accessedEnvironments: [],
			accessedServices: [],
			canCreateProjects: true,
			canDeleteProjects: true,
			canCreateServices: true,
			canDeleteServices: true,
			canCreateEnvironments: true,
			canDeleteEnvironments: true,
			canAccessToTraefikFiles: true,
			canAccessToDocker: true,
			canAccessToAPI: true,
			canAccessToSSHKeys: true,
			canAccessToGitProviders: true,
		}),
	"platform/apiKeys:create": (r) =>
		r.owner.action(api.platform.apiKeys.create, {
			organizationId: r.org,
			name: "ci",
		}),
	"platform/apiKeys:revoke": (r) =>
		r.owner.mutation(api.platform.apiKeys.revoke, { apiKeyId: r.apiKeyId }),
	"platform/notifications:create": (r) =>
		r.owner.action(api.platform.notifications.create, {
			organizationId: r.org,
			name: "another",
			channel: { type: "slack", channel: "#ops" },
			events: NO_EVENTS,
			credentials: { webhookUrl: "https://hooks.slack.com/services/T/B/x" },
		}),
	"platform/notifications:update": (r) =>
		r.owner.action(api.platform.notifications.update, {
			notificationId: r.notificationId,
			credentials: { webhookUrl: "https://hooks.slack.com/services/T/B/y" },
		}),
	"platform/notifications:remove": (r) =>
		r.owner.mutation(api.platform.notifications.remove, {
			notificationId: r.notificationId,
		}),
	"platform/schedules:create": (r) =>
		r.owner.mutation(api.platform.schedules.create, {
			organizationId: r.org,
			target: { kind: "panel" },
			name: "another",
			cronExpression: "0 2 * * *",
			shellType: "sh",
			command: "true",
			script: "#!/bin/sh\ntrue\n",
			enabled: true,
		}),
	"platform/schedules:update": (r) =>
		r.owner.mutation(api.platform.schedules.update, {
			scheduleId: r.scheduleId,
			name: "nightly",
			cronExpression: "0 1 * * *",
			shellType: "sh",
			command: "echo changed",
			script: "#!/bin/sh\necho changed\n",
			enabled: true,
		}),
	"platform/schedules:setEnabled": (r) =>
		r.owner.mutation(api.platform.schedules.setEnabled, {
			scheduleId: r.scheduleId,
			enabled: true,
		}),
	"platform/schedules:runNow": (r) =>
		r.owner.mutation(api.platform.schedules.runNow, {
			scheduleId: r.scheduleId,
		}),
	"platform/vault:remove": (r) =>
		r.owner.mutation(api.platform.vault.remove, {
			vaultProviderId: r.vaultProviderId,
		}),
	"platform/vaultActions:create": (r) =>
		r.owner.action(api.platform.vaultActions.create, {
			organizationId: r.org,
			name: "another",
			providerType: "doppler",
			config: { serviceToken: "dp.st.other" },
			assignments: [],
		}),
	"platform/vaultActions:update": (r) =>
		r.owner.action(api.platform.vaultActions.update, {
			vaultProviderId: r.vaultProviderId,
			name: "main",
			providerType: "doppler",
			config: { serviceToken: "dp.st.changed" },
			assignments: [],
		}),
	"platform/projectTransferNode:duplicate": (r) =>
		r.owner.action(api.platform.projectTransferNode.duplicate, {
			sourceEnvironmentId: r.environmentId,
			name: "copy",
			includeServices: true,
			selectedServices: [{ id: r.applicationId, type: "application" }],
			duplicateInSameProject: true,
		}),
	"security:setRequireStepUp": (r) =>
		r.owner.mutation(api.security.setRequireStepUp, {
			organizationId: r.org,
			enabled: false,
		}),
	"servers:remove": (r) =>
		r.owner.mutation(api.servers.remove, { serverId: r.spareServerId }),
	"servers:setSetupScript": (r) =>
		r.owner.mutation(api.servers.setSetupScript, {
			serverId: r.serverId,
			script: "#!/bin/sh\necho hi\n",
		}),
	"infra/connectNode:generateCommand": (r) =>
		r.owner.action(api.infra.connectNode.generateCommand, {
			organizationId: r.org,
			name: "joined",
			serverType: "deploy",
		}),
	"live/sessions:open": (r) =>
		r.owner.action(api.live.sessions.open, {
			request: { kind: "hostTerminal", organizationId: r.org },
		}),
	"live/sandboxes:openSession": (r) =>
		r.owner.action(api.live.sandboxes.openSession, {
			sandboxId: r.sandboxId,
		}),
	"sources/bitbucket:create": (r) =>
		r.owner.action(api.sources.bitbucket.create, {
			organizationId: r.org,
			name: "Bitbucket",
			username: "u",
			email: "u@example.test",
			apiToken: "api-token",
			workspaceName: "w",
		}),
	"sources/bitbucket:update": (r) =>
		r.owner.action(api.sources.bitbucket.update, {
			gitProviderId: r.bitbucketProviderId,
			apiToken: "another-api-token",
		}),
	"sources/gitea:create": (r) =>
		r.owner.action(api.sources.gitea.create, {
			organizationId: r.org,
			name: "Gitea",
			giteaUrl: "https://gitea.example.test",
			clientId: "client",
			clientSecret: "client-secret",
		}),
	"sources/gitea:update": (r) =>
		r.owner.action(api.sources.gitea.update, {
			gitProviderId: r.giteaProviderId,
			clientSecret: "another-secret",
		}),
	"sources/gitea:beginAuthorize": (r) =>
		r.owner.mutation(api.sources.gitea.beginAuthorize, {
			gitProviderId: r.giteaProviderId,
		}),
	"sources/gitlab:create": (r) =>
		r.owner.action(api.sources.gitlab.create, {
			organizationId: r.org,
			name: "GitLab 2",
			gitlabUrl: "https://gitlab.example.test",
			applicationId: "app-id",
			secret: "client-secret",
		}),
	"sources/gitlab:update": (r) =>
		r.owner.action(api.sources.gitlab.update, {
			gitProviderId: r.gitlabProviderId,
			secret: "another-secret",
		}),
	"sources/gitlab:beginAuthorize": (r) =>
		r.owner.mutation(api.sources.gitlab.beginAuthorize, {
			gitProviderId: r.gitlabProviderId,
		}),
	"sources/github:beginManifest": (r) =>
		r.owner.mutation(api.sources.github.beginManifest, {
			organizationId: r.org,
		}),
	"sources/github:beginInstall": (r) =>
		r.owner.mutation(api.sources.github.beginInstall, {
			gitProviderId: r.githubProviderId,
		}),
	"sources/github:update": (r) =>
		r.owner.mutation(api.sources.github.update, {
			gitProviderId: r.githubProviderId,
			name: "GitHub",
			appName: "https://github.com/apps/renamed-app",
		}),
	"sources/providers:toggleShare": (r) =>
		r.owner.mutation(api.sources.providers.toggleShare, {
			gitProviderId: r.gitlabProviderId,
			sharedWithOrganization: false,
		}),
	"sources/providers:rename": (r) =>
		r.owner.mutation(api.sources.providers.rename, {
			gitProviderId: r.gitlabProviderId,
			name: "renamed",
		}),
	"sources/providers:remove": (r) =>
		r.owner.mutation(api.sources.providers.remove, {
			gitProviderId: r.gitlabProviderId,
		}),
	"sources/registries:create": (r) =>
		r.owner.action(api.sources.registries.create, {
			organizationId: r.org,
			registryName: "Another",
			registryUrl: "registry.example.test",
			username: "u",
			password: "p",
		}),
	"sources/registries:update": (r) =>
		r.owner.action(api.sources.registries.update, {
			registryId: r.registryId,
			password: "another",
		}),
	"sources/registries:remove": (r) =>
		r.owner.mutation(api.sources.registries.remove, {
			registryId: r.registryId,
		}),
	"sources/sshKeygen:generateSshKey": (r) =>
		r.owner.action(api.sources.sshKeygen.generateSshKey, {
			organizationId: r.org,
			name: "generated",
			type: "ed25519",
		}),
	"sshKeys:create": (r) =>
		r.owner.action(api.sshKeys.create, {
			organizationId: r.org,
			name: "added",
			publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample added",
			privateKey:
				"-----BEGIN OPENSSH PRIVATE KEY-----\nexample\n-----END OPENSSH PRIVATE KEY-----\n",
		}),
	"sshKeys:update": (r) =>
		r.owner.mutation(api.sshKeys.update, {
			sshKeyId: r.sshKeyId,
			name: "renamed",
		}),
	"sshKeys:remove": (r) =>
		r.owner.mutation(api.sshKeys.remove, { sshKeyId: r.sshKeyId }),
	"users:createWithCredentials": (r) =>
		r.owner.action(api.users.createWithCredentials, {
			organizationId: r.org,
			email: "new@example.test",
			password: "a-long-enough-password-1",
			role: "member",
		}),
	"users:invite": (r) =>
		r.owner.action(api.users.invite, {
			organizationId: r.org,
			email: "invited@example.test",
			role: "admin",
		}),
	"users:passwordResetLink": (r) =>
		r.owner.action(api.users.passwordResetLink, {
			organizationId: r.org,
			userId: r.memberId,
		}),
	"users:setDeactivated": (r) =>
		r.owner.mutation(api.users.setDeactivated, {
			organizationId: r.org,
			userId: r.memberId,
			deactivated: true,
		}),
	"users:removeAccount": (r) =>
		r.owner.mutation(api.users.removeAccount, { userId: r.memberId }),
	"account:changeEmailWithoutConfirmation": (r) =>
		r.owner.mutation(api.account.changeEmailWithoutConfirmation, {
			newEmail: "admin2@example.test",
		}),
};

const errorCode = (error: unknown) =>
	(error as { data?: { code?: unknown } })?.data?.code;

const describeError = (error: unknown) =>
	error instanceof Error ? error.message.slice(0, 300) : String(error);

const TABLES = Object.keys(schema.tables);

// The components' own tables. The rate limiter's batch worker isn't a
// dependency of this package, so its two tables are named here. Resend
// isn't registered in these tests: a call that reached it would fail with
// "not registered" instead of changing anything.
const COMPONENT_TABLES: Record<string, string[]> = {
	betterAuth: Object.keys(authSchema.tables),
	rateLimiter: Object.keys(rateLimiterTest.schema.tables),
	"rateLimiter/batchWorker": ["workers", "workerState"],
};

type SnapshotCtx = {
	db: {
		query: (table: never) => { collect: () => Promise<unknown[]> };
		system: {
			query: (table: never) => { collect: () => Promise<unknown[]> };
		};
	};
};

// convex-test runs a handler inside a component with runInComponent (not in
// its types).
const inComponent = (
	t: TestConvex,
	component: string,
	handler: (ctx: SnapshotCtx) => Promise<Record<string, unknown[]>>,
) =>
	(
		t as unknown as {
			runInComponent: (
				path: string,
				fn: (ctx: SnapshotCtx) => Promise<Record<string, unknown[]>>,
			) => Promise<Record<string, unknown[]>>;
		}
	).runInComponent(component, handler);

// Every row of every table (the app's and its components'), the stored
// files and what is scheduled: a refused call must leave all of it as it
// was (an action can commit a mutation before it fails).
const snapshot = async (t: TestConvex) => {
	const rows: Record<string, unknown[]> = await t.run(async (ctx) => {
		const found: Record<string, unknown[]> = {};
		for (const table of TABLES) {
			found[table] = await ctx.db.query(table as never).collect();
		}
		found._scheduled_functions = await ctx.db.system
			.query("_scheduled_functions")
			.collect();
		found._storage = await ctx.db.system.query("_storage").collect();
		return found;
	});
	for (const [component, tables] of Object.entries(COMPONENT_TABLES)) {
		Object.assign(
			rows,
			await inComponent(t, component, async (ctx) => {
				const found: Record<string, unknown[]> = {};
				for (const table of tables) {
					found[`${component}:${table}`] = await ctx.db
						.query(table as never)
						.collect();
				}
				found[`${component}:_scheduled_functions`] = await ctx.db.system
					.query("_scheduled_functions" as never)
					.collect();
				return found;
			}),
		);
	}
	return rows;
};

const changedTables = (
	before: Record<string, unknown[]>,
	after: Record<string, unknown[]>,
) =>
	Object.keys(after).filter(
		(table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]),
	);

// Arguments that pass the validator: the first member of each union, no
// optional fields, ids of existing rows where there are any.
type ValidatorJson = {
	type: string;
	value?: unknown;
	tableName?: string;
};
const argumentsFor = (
	validator: ValidatorJson,
	ids: Record<string, string>,
): unknown => {
	switch (validator.type) {
		case "object":
			return Object.fromEntries(
				Object.entries(
					validator.value as Record<
						string,
						{ fieldType: ValidatorJson; optional: boolean }
					>,
				)
					.filter(([, field]) => !field.optional)
					.map(([key, field]) => [key, argumentsFor(field.fieldType, ids)]),
			);
		case "union":
			return argumentsFor((validator.value as ValidatorJson[])[0], ids);
		case "literal":
			return validator.value;
		case "array":
			return [];
		case "record":
			return {};
		case "id":
			return ids[validator.tableName ?? ""] ?? `999999${validator.tableName}`;
		case "string":
			return "x";
		case "number":
		case "float64":
			return 0;
		case "bigint":
		case "int64":
			return 0n;
		case "boolean":
			return false;
		case "bytes":
			return new ArrayBuffer(0);
		default:
			return null;
	}
};

const matches = (pattern: string, name: string) => pattern === name;

describe("every public writer, with the root organization's setting on", () => {
	test("is classified", () => {
		const functions = [...publicWriters().keys()];
		const classified = [
			...Object.keys(CALLS),
			...AGENT,
			...Object.keys(COVERED),
			...Object.keys(ALLOWED),
		];
		expect(
			functions.filter((name) => !classified.includes(name)),
			"These functions are new: make them ask for the step-up where they change what a root service runs, the panel host or an instance setting, and add them to CALLS; or add them to AGENT, COVERED or ALLOWED (with the reason they never need to ask)",
		).toEqual([]);
		expect(
			classified.filter(
				(pattern) => !functions.some((name) => matches(pattern, name)),
			),
			"Listed functions that no longer exist",
		).toEqual([]);
		expect(
			classified.filter((name, index) => classified.indexOf(name) !== index),
			"Functions listed twice",
		).toEqual([]);
		expect(
			Object.keys(INSTANCE_ADMIN).filter((name) => !(name in CALLS)),
			"Instance administrator writes without a call",
		).toEqual([]);
		expect(
			Object.keys(OFF_FAILS).filter((name) => !(name in CALLS)),
			"Expected failures of functions not called",
		).toEqual([]);
	});

	test("the snapshot reads the components' tables and the stored files", async () => {
		const root = await seedRoot();
		const rows = await snapshot(root.t);
		for (const [component, tables] of Object.entries(COMPONENT_TABLES)) {
			for (const table of tables)
				expect(rows).toHaveProperty([`${component}:${table}`]);
		}
		expect(rows).toHaveProperty(["_storage"]);
		expect(rows["betterAuth:user"]?.length).toBeGreaterThan(0);
		expect(rows["betterAuth:session"]?.length).toBeGreaterThan(0);
	});

	test("COVERED points at tests that exist", () => {
		const missing = Object.entries(COVERED).filter(([, where]) => {
			const [file, title] = where.split(" > ");
			const source = Object.entries(TEST_SOURCES).find(([path]) =>
				path.endsWith(`/${file}`),
			)?.[1];
			// Vite leaves the importing file out of its own glob.
			if (file === "serviceConfigGuard.test.ts") return title !== TEMPLATE_TEST;
			return !source?.includes(`"${title}"`);
		});
		expect(missing).toEqual([]);
	});

	test("agent callbacks refuse a user's session and change nothing", async () => {
		const root = await seedRoot();
		const ids = await root.t.run(async (ctx) => {
			const found: Record<string, string> = {};
			for (const table of TABLES) {
				const row = await ctx.db.query(table as never).first();
				if (row) found[table] = (row as { _id: string })._id;
			}
			return found;
		});
		const writers = publicWriters();
		const before = await snapshot(root.t);
		const wrong: string[] = [];
		for (const name of AGENT) {
			const fn = writers.get(name);
			if (!fn?.exportArgs) continue;
			const args = argumentsFor(JSON.parse(fn.exportArgs()), ids);
			const run = (fn.isMutation ? root.owner.mutation : root.owner.action) as (
				f: unknown,
				a: unknown,
			) => Promise<unknown>;
			const call = run(fn, args);
			try {
				await call;
				wrong.push(`${name}: went through`);
			} catch (error) {
				if (!describeError(error).includes("Agent authentication required")) {
					wrong.push(`${name}: ${describeError(error)}`);
				}
			}
		}
		expect(wrong).toEqual([]);
		expect(changedTables(before, await snapshot(root.t))).toEqual([]);
	});

	// One round trip per public writer: well past the default five seconds
	// on a busy machine.
	test("each call is refused without a recent step-up and changes nothing", {
		timeout: 30_000,
	}, async () => {
		const root = await seedRoot();
		const wrong: string[] = [];
		for (const [name, call] of Object.entries(CALLS)) {
			const before = await snapshot(root.t);
			try {
				await call(root);
				wrong.push(`${name}: went through`);
			} catch (error) {
				if (errorCode(error) !== STEP_UP_REQUIRED) {
					wrong.push(`${name}: ${describeError(error)}`);
				}
			}
			const changed = changedTables(before, await snapshot(root.t));
			if (changed.length > 0) wrong.push(`${name}: changed ${changed}`);
		}
		expect(wrong).toEqual([]);
	});

	// A fresh organization for each call, with the setting off: the call goes
	// through (or fails only as OFF_FAILS says), and an instance
	// administrator write leaves its audit event.
	test.each(Object.keys(CALLS))(
		"with the setting off, %s goes through",
		async (name) => {
			const root = await seedRoot({ stepUp: false });
			const audited = () =>
				root.t.run(async (ctx) =>
					(await ctx.db.query("auditEvents").collect()).map(
						(row) => row.action,
					),
				);
			const before = await audited();
			const expected = OFF_FAILS[name];
			try {
				await CALLS[name](root);
			} catch (error) {
				if (!expected || !describeError(error).includes(expected.error)) {
					throw error;
				}
				return;
			}
			expect(expected, "listed in OFF_FAILS but went through").toBeUndefined();
			const action = INSTANCE_ADMIN[name];
			if (action) {
				const after = await audited();
				expect(after.filter((a) => a === action).length).toBeGreaterThan(
					before.filter((a) => a === action).length,
				);
			}
		},
		30_000,
	);

	test(TEMPLATE_TEST, async () => {
		const root = await seedRoot();
		await expect(
			root.owner.mutation(internal.compose.templates.createFromTemplate, {
				environmentId: root.environmentId,
				name: "template",
				appName: "template",
				composeFile: plain,
				env: { iv: "", ciphertext: "" },
				domains: [],
				mounts: [],
			}),
		).rejects.toThrow(
			expect.objectContaining({
				data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
			}),
		);
	});
});

describe("shared memory and the log driver", () => {
	const refusal = expect.objectContaining({
		data: expect.objectContaining({ code: STEP_UP_REQUIRED }),
	});

	test("setting them on a root service asks, through every writer", async () => {
		const root = await seedRoot();
		const runtimeRows = () =>
			root.t.run(
				async (ctx) =>
					(await ctx.db.query("serviceRuntimeSettings").collect()).length,
			);
		await expect(
			root.owner.mutation(api.applications.settings.updateServiceSettings, {
				applicationId: root.applicationId,
				shmSize: "1g",
			}),
		).rejects.toThrow(refusal);
		await expect(
			root.owner.mutation(api.applications.applications.update, {
				applicationId: root.applicationId,
				logDriverSwarm: { Name: "local" },
			}),
		).rejects.toThrow(refusal);
		await expect(
			root.owner.mutation(api.databases.databases.updateServiceSettings, {
				databaseId: root.databaseId,
				logDriverSwarm: { Name: "local" },
			}),
		).rejects.toThrow(refusal);
		expect(await runtimeRows()).toBe(0);
	});

	test("a database's settings form replaces them all: leaving one out clears it, and asks", async () => {
		const root = await seedRoot({ stepUp: false });
		await root.owner.mutation(api.databases.databases.updateServiceSettings, {
			databaseId: root.databaseId,
			shmSize: "1g",
			labelsSwarm: [{ key: "team", value: "db" }],
		});
		await root.t.run((ctx) =>
			ctx.db.insert("organizationSecurity", {
				organizationId: root.org,
				requireStepUp: true,
			}),
		);
		await expect(
			root.owner.mutation(api.databases.databases.updateServiceSettings, {
				databaseId: root.databaseId,
			}),
		).rejects.toThrow(refusal);
		const database = await root.t.run((ctx) =>
			ctx.db.get("databases", root.databaseId),
		);
		expect(database?.labelsSwarm).toEqual([{ key: "team", value: "db" }]);
	});
});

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

describe("after one step-up", () => {
	test("the root organization's everyday work goes through and the agent runs it trusted", async () => {
		const root = await seedRoot();
		const agent = asAgent(root.t, await addAgent(root.t));
		await root.t.mutation(internal.stepUp.grant, {
			sessionId: root.sessionId,
			userId: root.ownerId,
			organizationId: root.org,
			method: "password",
		});
		const applicationId = await root.owner.mutation(
			api.applications.applications.create,
			{ environmentId: root.environmentId, name: "Shop", appName: "shop" },
		);
		await root.owner.action(api.applications.applications.saveDockerSource, {
			applicationId,
			image: "nginx:alpine",
		});
		await root.owner.action(api.applications.applications.saveEnvironment, {
			applicationId,
			env: "A=1",
		});
		await root.owner.mutation(api.infra.domains.create, {
			owner: { kind: "application", id: applicationId },
			host: "shop.example.test",
			port: 80,
			https: false,
			certificateType: "none",
		});
		await root.owner.mutation(api.applications.deploy.deploy, {
			applicationId,
		});
		const { lease, spec } = await claim(agent, "application.deploy");
		expect((spec as { trusted?: boolean }).trusted).toBe(true);
		expect(
			await agent.query(api.applications.agent.getDeployContext, lease),
		).not.toBeNull();
		await agent.mutation(api.agent.complete, {
			...lease,
			result: { kind: "none" },
		});
	});
});

// Public writers that take an organizationId and a user: the caller picks
// which organization to act through. An account-wide change (the account
// spans every organization it belongs to) always needs a recent sign-in or
// step-up of the caller, whatever any organization's setting says; anything
// else must only touch the user's membership in that one organization.
const ACCOUNT_WIDE = ["users:passwordResetLink", "users:setDeactivated"];
const MEMBERSHIP_ONLY: Record<string, string> = {
	"permissions:assign": "the member's permissions in that organization only",
	"users:createWithCredentials":
		"a new account, in this organization only (an existing address is refused)",
	"users:invite": "an invitation to this organization",
	"sources/bitbucket:create": "the Bitbucket account's email, not a user",
};

const USER_ARGS = ["userId", "targetUserId", "memberId", "email"];

const argNames = (fn: Registered): string[] => {
	const json = JSON.parse(fn.exportArgs?.() ?? "{}") as {
		type?: string;
		value?: Record<string, unknown>;
	};
	return json.type === "object" ? Object.keys(json.value ?? {}) : [];
};

// Better Auth's organization routes (POST /api/auth/organization/*) and
// why each is safe for a session without a recent step-up.
const ORGANIZATION_ROUTES: Record<string, string> = {
	"/organization/create":
		"asks under the root organization's setting (instance administrator only)",
	"/organization/delete":
		"asks in the organization; the root organization can't be deleted",
	"/organization/leave": "the instance administrator can't leave the root",
	"/organization/remove-member":
		"asks in the organization; the instance administrator can't be removed from the root",
	"/organization/update-member-role":
		"asks in the organization; the instance administrator stays owner or admin of the root",
	"/organization/invite-member": "asks in the organization",
	"/organization/update": "a name, slug and logo",
	"/organization/set-active": "which organization the session shows",
	"/organization/accept-invitation":
		"joins an organization; the root is pinned, so joining never moves it",
	"/organization/reject-invitation": "declines an invitation",
	"/organization/cancel-invitation": "withdraws an invitation",
	"/organization/get-invitation": "a read",
	"/organization/list-invitations": "a read",
	"/organization/list-user-invitations": "a read",
	"/organization/get-full-organization": "a read",
	"/organization/get-organization": "a read",
	"/organization/list": "a read",
	"/organization/check-slug": "a read",
	"/organization/get-active-member": "a read",
	"/organization/get-active-member-role": "a read",
	"/organization/list-members": "a read",
	"/organization/has-permission": "a read",
};

describe("callers that choose where to act", () => {
	test("every writer taking an organization and a user is classified", () => {
		const found = [...publicWriters()]
			.filter(([, fn]) => {
				const names = argNames(fn);
				return (
					names.includes("organizationId") &&
					names.some((name) => USER_ARGS.includes(name))
				);
			})
			.map(([name]) => name);
		const classified = [...ACCOUNT_WIDE, ...Object.keys(MEMBERSHIP_ONLY)];
		expect(
			found.filter((name) => !classified.includes(name)),
			"Account-wide? Make it call requireAccountConfirmation and add it to ACCOUNT_WIDE; otherwise add it to MEMBERSHIP_ONLY with the reason",
		).toEqual([]);
		expect(classified.filter((name) => !found.includes(name))).toEqual([]);
	});

	test("account-wide changes ask with every organization's setting off, and change nothing", async () => {
		const root = await seedRoot({ stepUp: false });
		const wrong: string[] = [];
		for (const name of ACCOUNT_WIDE) {
			const before = await snapshot(root.t);
			try {
				await CALLS[name]?.(root);
				wrong.push(`${name}: went through`);
			} catch (error) {
				const data = (
					error as { data?: { code?: unknown; organizationId?: unknown } }
				).data;
				if (
					data?.code !== STEP_UP_REQUIRED ||
					data.organizationId !== "account"
				) {
					wrong.push(`${name}: ${describeError(error)}`);
				}
			}
			const changed = changedTables(before, await snapshot(root.t));
			if (changed.length > 0) wrong.push(`${name}: changed ${changed}`);
		}
		expect(wrong).toEqual([]);
	});

	test("every Better Auth organization route is classified, and the guarded ones are guarded", async () => {
		authEnv();
		const t = setup();
		const paths = await t.run(async (ctx) =>
			Object.values(createAuth(ctx).api as Record<string, { path?: unknown }>)
				.map((endpoint) => endpoint.path)
				.filter(
					(path): path is string =>
						typeof path === "string" && path.startsWith("/organization/"),
				),
		);
		expect(
			paths.filter((path) => !(path in ORGANIZATION_ROUTES)),
			"New organization routes: guard them in lib/authSecurity.ts if they can move the root organization or need a step-up, then add them here",
		).toEqual([]);
		expect(
			Object.keys(ORGANIZATION_ROUTES).filter((path) => !paths.includes(path)),
		).toEqual([]);
		expect([...ROOT_ORGANIZATION_PATHS].sort()).toEqual(
			[
				"/organization/create",
				"/organization/delete",
				"/organization/leave",
				"/organization/remove-member",
				"/organization/update-member-role",
			].sort(),
		);
		expect([...DANGEROUS_ORGANIZATION_PATHS].sort()).toEqual(
			[
				"/organization/delete",
				"/organization/invite-member",
				"/organization/remove-member",
				"/organization/update-member-role",
			].sort(),
		);
	});
});
