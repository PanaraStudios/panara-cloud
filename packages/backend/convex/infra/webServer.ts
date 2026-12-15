import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
	action,
	internalAction,
	internalMutation,
	internalQuery,
	type MutationCtx,
	mutation,
	type QueryCtx,
	query,
} from "../_generated/server";
import { siteUrl } from "../authOptions";
import { requireCaller } from "../lib/access";
import { recordAudit } from "../lib/audit";
import { parseYaml } from "../lib/boundedYaml";
import { encryptSecret } from "../lib/crypto";
import {
	isTrustedRequester,
	requireStepUpForTrustedChange,
} from "../lib/hostPolicy";
import { enqueueJob } from "../lib/jobs";
import { requirePermission } from "../lib/permissions";
import { requireRecentStepUp } from "../lib/stepUp";
import { LOCAL_PARTITION } from "../tables/core";
import { certificateType, traefikPort } from "../tables/infra";
import {
	checkInstanceAdmin,
	type HostScope,
	partitionOf,
	requireHostAccess,
	requireInstanceAdmin,
} from "./access";
import { enqueueHostJob, enqueueOp, traefikGroup } from "./hostJobs";
import { getRoutingOwner, panelHostDomains } from "./routing";
import {
	DASHBOARD_CONFIG_FILE,
	DASHBOARD_PORT,
	DASHBOARD_USER,
	hasDashboardCredentials,
	MANAGED_TRAEFIK_FILES,
	putDashboardCredentials,
	readDashboardPassword,
	type SealedDashboardCredentials,
	sealDashboardCredentials,
	sealedDashboardCredentials,
} from "./traefikDashboard";
import { isIp, normalizeHost, validatePort } from "./validation";

export const TRAEFIK_ENV_SECRET = "infra.traefikEnv";
const MAX_ENV_LENGTH = 64 * 1024;
const MAX_TRAEFIK_FILE = 512 * 1024;
const RESERVED_TRAEFIK_PORTS = new Set([80, 443, 8080]);

export const DEFAULT_WEB_SERVER_SETTINGS = {
	key: "instance" as const,
	https: false,
	certificateType: "none" as const,
	enableDockerCleanup: false,
	cleanupCacheApplications: false,
	cleanupCacheOnPreviews: false,
	cleanupCacheOnCompose: false,
};

export const loadWebServerSettings = async (ctx: QueryCtx) =>
	(await ctx.db
		.query("webServerSettings")
		.withIndex("by_key", (q) => q.eq("key", "instance"))
		.unique()) ?? null;

const upsertWebServerSettings = async (
	ctx: MutationCtx,
	fields: Partial<Omit<Doc<"webServerSettings">, "_id" | "_creationTime">>,
) => {
	const current = await loadWebServerSettings(ctx);
	if (current) {
		await ctx.db.patch("webServerSettings", current._id, fields);
	} else {
		await ctx.db.insert("webServerSettings", {
			...DEFAULT_WEB_SERVER_SETTINGS,
			...fields,
		});
	}
};

const INSTALLER_URL = "https://cloud.panara.studio/install.sh";

const shellQuote = (value: string) =>
	/^[A-Za-z0-9_.@:/-]*$/.test(value)
		? value
		: `'${value.replaceAll("'", "'\\''")}'`;

// The command that makes the installer serve the panel on `host`, or on the
// server's IP address when there is none.
export const installerCommand = (panel: {
	host?: string;
	https: boolean;
	letsEncryptEmail?: string;
}) => {
	const vars = panel.host
		? [
				`PANARA_CLOUD_DOMAIN=${shellQuote(panel.host)}`,
				`PANARA_CLOUD_HTTPS=${panel.https}`,
				...(panel.https && panel.letsEncryptEmail
					? [
							`PANARA_CLOUD_LETSENCRYPT_EMAIL=${shellQuote(panel.letsEncryptEmail)}`,
						]
					: []),
			]
		: ["PANARA_CLOUD_DOMAIN="];
	return `curl -fsSL ${INSTALLER_URL} | sudo ${vars.join(" ")} sh`;
};

// The domain the installer serves the panel on, from SITE_URL: null on an
// install that is reached by IP address (or a bare name such as localhost).
const installedDomain = (site: string) => {
	try {
		const url = new URL(site);
		if (isIp(url.hostname.replace(/^\[|\]$/g, ""))) return null;
		if (!url.hostname.includes(".")) return null;
		return { host: url.hostname, https: url.protocol === "https:" };
	} catch {
		return null;
	}
};

// The domain saved here only routes the panel in Traefik. Sign-in, the
// address browsers reach Convex on, the live endpoint's origin and the links
// in emails follow SITE_URL and the services' environment, which only the
// installer sets, on the panel host. This says whether the two agree and,
// when they don't, what to run there.
//   "domain": a domain is saved here that the panel does not run on yet
//   "ip": no domain is saved here but the panel still runs on one
export const panelAddress = (
	settings: { host?: string; https: boolean; letsEncryptEmail?: string } | null,
	site: string,
): { siteUrl: string; pending: "domain" | "ip" | null; command?: string } => {
	const installed = installedDomain(site);
	if (settings?.host) {
		if (
			installed?.host === settings.host &&
			installed.https === settings.https
		) {
			return { siteUrl: site, pending: null };
		}
		return {
			siteUrl: site,
			pending: "domain",
			command: installerCommand(settings),
		};
	}
	if (installed) {
		return {
			siteUrl: site,
			pending: "ip",
			command: installerCommand({ https: false }),
		};
	}
	return { siteUrl: site, pending: null };
};

const isInstanceAdminCaller = async (ctx: QueryCtx) => {
	try {
		await checkInstanceAdmin(ctx);
		return true;
	} catch {
		return false;
	}
};

// Every signed-in user reads the panel's addresses (DNS instructions need
// serverIp) and the panel-host flags their pages show. The rest (the
// administrator's Let's Encrypt email, cache cleanup, the template source)
// is the instance administrator's; users of other organizations share the
// instance and must not read it.
export const get = query({
	args: {},
	handler: async (ctx) => {
		await requireCaller(ctx);
		const settings = (await loadWebServerSettings(ctx)) ?? {
			...DEFAULT_WEB_SERVER_SETTINGS,
			serverIp: undefined as string | undefined,
			host: undefined as string | undefined,
			letsEncryptEmail: undefined as string | undefined,
			publicIp: undefined as string | undefined,
			publicIpCheckedAt: undefined as number | undefined,
		};
		if (await isInstanceAdminCaller(ctx)) {
			return { ...settings, panelAddress: panelAddress(settings, siteUrl()) };
		}
		return {
			panelAddress: undefined,
			key: settings.key,
			serverIp: settings.serverIp,
			host: settings.host,
			https: settings.https,
			certificateType: settings.certificateType,
			enableDockerCleanup: settings.enableDockerCleanup,
			cleanupCacheApplications: false,
			cleanupCacheOnPreviews: false,
			cleanupCacheOnCompose: false,
			remoteServersOnly:
				"remoteServersOnly" in settings
					? settings.remoteServersOnly
					: undefined,
			publicIp: settings.publicIp,
			publicIpCheckedAt: settings.publicIpCheckedAt,
			letsEncryptEmail: undefined,
		};
	},
});

export const isInstanceAdmin = query({
	args: {},
	handler: async (ctx) => await isInstanceAdminCaller(ctx),
});

// Assigns the panel's domain: routes the panel through Traefik on the
// panel host and sets the Let's Encrypt account email.
export const assignDomain = mutation({
	args: {
		host: v.optional(v.string()),
		https: v.boolean(),
		certificateType,
		letsEncryptEmail: v.optional(v.string()),
	},
	handler: async (ctx, args) => {
		const { userId, organizationId } = await requireInstanceAdmin(ctx, {
			change: "panel domain",
		});
		const host = args.host ? normalizeHost(args.host) : undefined;
		const email = args.letsEncryptEmail?.trim() || undefined;
		if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
			throw new ConvexError("Invalid email address");
		}
		// On an install the installer serves on a domain, the routing must keep
		// that domain: every signed-in browser, and sign-in itself, is on it.
		const site = siteUrl();
		const installed = installedDomain(site);
		if (
			installed &&
			(host !== installed.host || args.https !== installed.https)
		) {
			const command = installerCommand({
				host,
				https: args.https,
				letsEncryptEmail: email,
			});
			throw new ConvexError(
				host
					? `The panel runs on ${site}, which the installer set up. Changing its domain or HTTPS here would cut that address off. To move the panel, run on the server: ${command}`
					: `The panel runs on ${site}, which the installer set up. Removing the domain here would leave the panel unreachable. To serve it on the server's IP address, run on the server: ${command}`,
			);
		}
		if (host) {
			const [taken] = await panelHostDomains(ctx, host);
			if (taken) {
				const service = (await getRoutingOwner(ctx, taken.owner))?.appName;
				throw new ConvexError(
					`${host} is used by a domain of ${service ? `the service ${service}` : "a service"}. Remove that domain, and redeploy the service if it is a compose stack, then assign ${host} to the panel`,
				);
			}
		}
		if (args.certificateType === "letsencrypt" && args.https && !email) {
			const current = await loadWebServerSettings(ctx);
			if (!current?.letsEncryptEmail) {
				throw new ConvexError("Let's Encrypt requires an email address");
			}
		}
		await upsertWebServerSettings(ctx, {
			host,
			https: args.https,
			certificateType: args.certificateType,
			...(email ? { letsEncryptEmail: email } : {}),
		});
		return await enqueueHostJob(
			ctx,
			{ organizationId, partition: LOCAL_PARTITION, userId },
			traefikGroup(LOCAL_PARTITION),
			{ kind: "infra.webServerApply" },
			{ idempotent: true, maxAttempts: 2 },
		);
	},
});

export const updateServerIp = mutation({
	args: { serverIp: v.string() },
	handler: async (ctx, { serverIp }) => {
		await requireInstanceAdmin(ctx, { change: "panel IP address" });
		const value = serverIp.trim();
		if (value && !isIp(value)) throw new ConvexError("Invalid IP address");
		await upsertWebServerSettings(ctx, { serverIp: value || undefined });
	},
});

export const updateCacheCleanup = mutation({
	args: {
		cleanupCacheApplications: v.boolean(),
		cleanupCacheOnPreviews: v.boolean(),
		cleanupCacheOnCompose: v.boolean(),
	},
	handler: async (ctx, args) => {
		await requireInstanceAdmin(ctx, { change: "build cache clean-up" });
		await upsertWebServerSettings(ctx, args);
	},
});

const MAX_BUILDS_CONCURRENCY = 100;

// Build slots of the panel host (the web server's buildsConcurrency).
export const getLocalBuildsConcurrency = query({
	args: {},
	handler: async (ctx) => {
		await requireInstanceAdmin(ctx);
		const settings = await ctx.db
			.query("instanceSettings")
			.withIndex("by_key", (q) => q.eq("key", "instance"))
			.unique();
		return settings?.localBuildsConcurrency ?? 1;
	},
});

export const setLocalBuildsConcurrency = mutation({
	args: { buildsConcurrency: v.number() },
	handler: async (ctx, { buildsConcurrency }) => {
		await requireInstanceAdmin(ctx, { change: "panel build slots" });
		if (
			!Number.isInteger(buildsConcurrency) ||
			buildsConcurrency < 1 ||
			buildsConcurrency > MAX_BUILDS_CONCURRENCY
		) {
			throw new ConvexError(
				`Builds concurrency must be between 1 and ${MAX_BUILDS_CONCURRENCY}`,
			);
		}
		const settings = await ctx.db
			.query("instanceSettings")
			.withIndex("by_key", (q) => q.eq("key", "instance"))
			.unique();
		if (settings) {
			await ctx.db.patch("instanceSettings", settings._id, {
				localBuildsConcurrency: buildsConcurrency,
			});
		} else {
			await ctx.db.insert("instanceSettings", {
				key: "instance",
				localBuildsConcurrency: buildsConcurrency,
			});
		}
	},
});

export const loadTraefikSettings = (
	ctx: QueryCtx,
	serverId: Id<"servers"> | undefined,
) =>
	ctx.db
		.query("traefikSettings")
		.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
		.unique();

const upsertTraefikSettings = async (
	ctx: MutationCtx,
	scope: HostScope,
	fields: Partial<
		Pick<
			Doc<"traefikSettings">,
			"additionalPorts" | "dashboardEnabled" | "envManaged"
		>
	>,
): Promise<Id<"traefikSettings">> => {
	const current = await loadTraefikSettings(ctx, scope.serverId);
	if (current) {
		await ctx.db.patch("traefikSettings", current._id, fields);
		return current._id;
	}
	return await ctx.db.insert("traefikSettings", {
		organizationId: scope.organizationId,
		serverId: scope.serverId,
		additionalPorts: [],
		dashboardEnabled: false,
		envManaged: false,
		...fields,
	});
};

const enqueueTraefikApply = (ctx: MutationCtx, scope: HostScope) =>
	enqueueHostJob(
		ctx,
		scope,
		traefikGroup(scope.partition),
		{ kind: "infra.traefikApply", serverId: scope.serverId },
		{ idempotent: true },
	);

export const getTraefikSettings = query({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }) => {
		await requireHostAccess(ctx, serverId, "admin");
		const settings = await loadTraefikSettings(ctx, serverId);
		return {
			additionalPorts: settings?.additionalPorts ?? [],
			dashboardEnabled: settings?.dashboardEnabled ?? false,
			envManaged: settings?.envManaged ?? false,
		};
	},
});

// Traefik runs with the Docker socket: its configuration is host access.
export const requireTraefikStepUp = async (
	ctx: MutationCtx,
	scope: { organizationId: string; server?: { name: string } | null },
	what: string,
) => {
	await requireRecentStepUp(ctx, scope.organizationId);
	await recordAudit(ctx, {
		action: "traefik.update",
		organizationId: scope.organizationId,
		target: { type: "server", name: scope.server?.name ?? "panel host" },
		details: { what },
	});
};

// Whether switching the dashboard on needs a new password. Also what the
// actions below authorize their caller with before they hash one.
export const dashboardNeedsPassword = internalQuery({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }) => {
		await requireHostAccess(ctx, serverId, "admin");
		const settings = await loadTraefikSettings(ctx, serverId);
		return !settings || !(await hasDashboardCredentials(ctx, settings._id));
	},
});

// The dashboard is served behind a password the panel generates the first
// time it is switched on; switching it off and on again keeps the password.
export const setDashboard = action({
	args: { serverId: v.optional(v.id("servers")), enabled: v.boolean() },
	handler: async (ctx, { serverId, enabled }): Promise<Id<"jobs">> => {
		const needsPassword: boolean =
			enabled &&
			(await ctx.runQuery(internal.infra.webServer.dashboardNeedsPassword, {
				serverId,
			}));
		return await ctx.runMutation(internal.infra.webServer.storeDashboard, {
			serverId,
			enabled,
			credentials: needsPassword ? await sealDashboardCredentials() : undefined,
		});
	},
});

export const storeDashboard = internalMutation({
	args: {
		serverId: v.optional(v.id("servers")),
		enabled: v.boolean(),
		credentials: v.optional(sealedDashboardCredentials),
	},
	handler: async (ctx, { serverId, enabled, credentials }) => {
		const scope = await requireHostAccess(ctx, serverId, "admin");
		await requireTraefikStepUp(ctx, scope, "dashboard");
		const settingsId = await upsertTraefikSettings(ctx, scope, {
			dashboardEnabled: enabled,
		});
		if (enabled && !(await hasDashboardCredentials(ctx, settingsId))) {
			if (!credentials) {
				throw new ConvexError("The dashboard has no password yet. Try again");
			}
			await putDashboardCredentials(
				ctx,
				{ _id: settingsId, organizationId: scope.organizationId },
				credentials,
			);
		}
		return await enqueueTraefikApply(ctx, scope);
	},
});

// What signs in to the dashboard, for whoever may switch it on and off.
// null while it is off.
export const getDashboardAccess = query({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }) => {
		await requireHostAccess(ctx, serverId, "admin");
		const settings = await loadTraefikSettings(ctx, serverId);
		if (!settings?.dashboardEnabled) return null;
		const password = await readDashboardPassword(ctx, settings._id);
		if (password === null) return null;
		return { port: DASHBOARD_PORT, user: DASHBOARD_USER, password };
	},
});

export const regenerateDashboardPassword = action({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }): Promise<Id<"jobs">> => {
		await ctx.runQuery(internal.infra.webServer.dashboardNeedsPassword, {
			serverId,
		});
		return await ctx.runMutation(
			internal.infra.webServer.replaceDashboardPassword,
			{ serverId, credentials: await sealDashboardCredentials() },
		);
	},
});

export const replaceDashboardPassword = internalMutation({
	args: {
		serverId: v.optional(v.id("servers")),
		credentials: sealedDashboardCredentials,
	},
	handler: async (ctx, { serverId, credentials }) => {
		const scope = await requireHostAccess(ctx, serverId, "admin");
		await requireTraefikStepUp(ctx, scope, "dashboard password");
		const settings = await loadTraefikSettings(ctx, serverId);
		if (!settings?.dashboardEnabled) {
			throw new ConvexError("The Traefik dashboard is off");
		}
		await putDashboardCredentials(
			ctx,
			{ _id: settings._id, organizationId: scope.organizationId },
			credentials,
		);
		return await enqueueTraefikApply(ctx, scope);
	},
});

// Gives a dashboard that was switched on before it had a password one (see
// protectOpenDashboards). If the password can't be made, the dashboard is
// switched off instead: it must not stay open.
export const protectDashboard = internalAction({
	args: { settingsId: v.id("traefikSettings") },
	handler: async (ctx, { settingsId }) => {
		let credentials: SealedDashboardCredentials | undefined;
		try {
			credentials = await sealDashboardCredentials();
		} catch {
			credentials = undefined;
		}
		await ctx.runMutation(internal.infra.webServer.storeDashboardProtection, {
			settingsId,
			credentials,
		});
	},
});

export const storeDashboardProtection = internalMutation({
	args: {
		settingsId: v.id("traefikSettings"),
		credentials: v.optional(sealedDashboardCredentials),
	},
	handler: async (ctx, { settingsId, credentials }) => {
		const settings = await ctx.db.get("traefikSettings", settingsId);
		if (!settings?.dashboardEnabled) return;
		if (await hasDashboardCredentials(ctx, settingsId)) return;
		if (credentials) {
			await putDashboardCredentials(ctx, settings, credentials);
		} else {
			await ctx.db.patch("traefikSettings", settingsId, {
				dashboardEnabled: false,
			});
		}
		const server = settings.serverId
			? await ctx.db.get("servers", settings.serverId)
			: null;
		await recordAudit(ctx, {
			action: "traefik.update",
			organizationId: settings.organizationId,
			target: { type: "server", name: server?.name ?? "panel host" },
			details: {
				what: credentials ? "dashboard password" : "dashboard switched off",
			},
		});
		const partition = partitionOf(settings.serverId);
		await enqueueJob(ctx, {
			organizationId: settings.organizationId,
			partition,
			group: traefikGroup(partition),
			spec: { kind: "infra.traefikApply", serverId: settings.serverId },
			idempotent: true,
			maxAttempts: 3,
		});
	},
});

export const setAdditionalPorts = mutation({
	args: {
		serverId: v.optional(v.id("servers")),
		additionalPorts: v.array(traefikPort),
	},
	handler: async (ctx, { serverId, additionalPorts }) => {
		const scope = await requireHostAccess(ctx, serverId, "admin");
		if (additionalPorts.length > 50) throw new ConvexError("Too many ports");
		const seen = new Set<string>();
		for (const port of additionalPorts) {
			validatePort(port.targetPort, "Target port");
			validatePort(port.publishedPort, "Published port");
			if (RESERVED_TRAEFIK_PORTS.has(port.publishedPort)) {
				throw new ConvexError(
					`Port ${port.publishedPort} is managed by Panara Cloud`,
				);
			}
			const key = `${port.publishedPort}/${port.protocol}`;
			if (seen.has(key)) throw new ConvexError(`Duplicate port ${key}`);
			seen.add(key);
		}
		await requireTraefikStepUp(ctx, scope, "additional ports");
		await upsertTraefikSettings(ctx, scope, { additionalPorts });
		return await enqueueTraefikApply(ctx, scope);
	},
});

// Recreates Traefik with the recommended version and the desired settings.
export const applyTraefik = mutation({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }) => {
		const scope = await requireHostAccess(ctx, serverId, "admin", {
			change: "Traefik recreated",
		});
		await requireStepUpForTrustedChange(ctx, scope.organizationId);
		return await enqueueTraefikApply(ctx, scope);
	},
});

// Env vars usually carry DNS-challenge credentials, so they are encrypted
// and only decrypted for the agent applying them. `null` hands control back
// to whatever env the running container has.
export const setTraefikEnv = action({
	args: {
		serverId: v.optional(v.id("servers")),
		env: v.union(v.string(), v.null()),
	},
	handler: async (ctx, { serverId, env }): Promise<Id<"jobs">> => {
		if (env !== null && env.length > MAX_ENV_LENGTH) {
			throw new ConvexError("Environment is too large");
		}
		const encrypted = env === null ? null : await encryptSecret(env);
		return await ctx.runMutation(internal.infra.webServer.storeTraefikEnv, {
			serverId,
			encrypted,
		});
	},
});

export const storeTraefikEnv = internalMutation({
	args: {
		serverId: v.optional(v.id("servers")),
		encrypted: v.union(
			v.object({ iv: v.string(), ciphertext: v.string() }),
			v.null(),
		),
	},
	handler: async (ctx, { serverId, encrypted }) => {
		const scope = await requireHostAccess(ctx, serverId, "admin");
		await requireTraefikStepUp(ctx, scope, "environment");
		const settingsId = await upsertTraefikSettings(ctx, scope, {
			envManaged: encrypted !== null,
		});
		const secret = await ctx.db
			.query("secrets")
			.withIndex("by_kind_and_ownerId", (q) =>
				q.eq("kind", TRAEFIK_ENV_SECRET).eq("ownerId", settingsId),
			)
			.unique();
		if (encrypted === null) {
			if (secret) await ctx.db.delete("secrets", secret._id);
		} else if (secret) {
			await ctx.db.patch("secrets", secret._id, encrypted);
		} else {
			await ctx.db.insert("secrets", {
				organizationId: scope.organizationId,
				kind: TRAEFIK_ENV_SECRET,
				ownerId: settingsId,
				...encrypted,
			});
		}
		return await enqueueTraefikApply(ctx, scope);
	},
});

export const reloadTraefik = mutation({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }) => {
		const scope = await requireHostAccess(ctx, serverId, "admin", {
			change: "Traefik reloaded",
		});
		await requireStepUpForTrustedChange(ctx, scope.organizationId);
		return await enqueueHostJob(ctx, scope, traefikGroup(scope.partition), {
			kind: "infra.dockerAction",
			serverId,
			action: { type: "traefikRestart" },
		});
	},
});

// Paths are relative to /etc/panara-cloud/traefik (e.g. "traefik.yml",
// "dynamic/middlewares.yml"); the agent rejects anything escaping it.
const validateTraefikPath = (path: string) => {
	if (
		!path ||
		path.length > 512 ||
		path.startsWith("/") ||
		path.split("/").some((part) => part === ".." || part === "") ||
		!/^[A-Za-z0-9._/-]+$/.test(path)
	) {
		throw new ConvexError("Invalid Traefik file path");
	}
	if (path.endsWith("acme.json")) {
		throw new ConvexError("acme.json holds private keys and is not editable");
	}
	if (path.split("/").at(-1) === DASHBOARD_CONFIG_FILE) {
		throw new ConvexError(
			"This file holds the dashboard's sign-in and is managed from the Traefik menu",
		);
	}
	if (MANAGED_TRAEFIK_FILES.includes(path.split("/").at(-1) ?? "")) {
		throw new ConvexError("This file is managed by Panara Cloud");
	}
	// Custom certificates' keys live in dynamic/certificates/ (managed on the
	// Certificates page, which never returns them); key files anywhere stay
	// out of the file browser.
	const lower = path.toLowerCase();
	if (lower.startsWith("dynamic/certificates/") || /\.(key|pem)$/.test(lower)) {
		throw new ConvexError(
			"Certificate and key files are managed on the Certificates page",
		);
	}
	return path;
};

const INTERNAL_SERVICE = /@internal\s*$/i;

const namesInternalService = (value: unknown): boolean =>
	typeof value === "string"
		? INTERNAL_SERVICE.test(value)
		: typeof value === "object" && value !== null
			? Object.values(value).some(namesInternalService)
			: false;

// A YAML file is read as Traefik reads it, so quoting and escapes don't
// hide a name. Anything else (TOML, or YAML the panel can't read) is
// searched as text, with TOML's \u escapes written out.
const fileNamesInternalService = (path: string, content: string) => {
	if (/\.ya?ml$/i.test(path)) {
		try {
			return namesInternalService(parseYaml(content, { merge: true }));
		} catch {}
	}
	return /@internal/i.test(
		content.replace(
			/\\u([0-9a-f]{4})|\\U([0-9a-f]{8})/gi,
			(written, short, long) => {
				const code = Number.parseInt(short ?? long, 16);
				return code <= 0x10ffff ? String.fromCodePoint(code) : written;
			},
		),
	);
};

// Traefik's own services (api@internal, dashboard@internal, ...) answer
// without a password wherever a router, a middleware or another service
// names one. The same policy as for compose labels (lib/composePolicy.ts):
// only the instance administrator saves a file that names one.
export const assertNoInternalService = async (
	ctx: QueryCtx,
	organizationId: string,
	path: string,
	content: string,
) => {
	if (!fileNamesInternalService(path, content)) return;
	if (await isTrustedRequester(ctx, organizationId)) return;
	throw new ConvexError(
		"This file uses one of Traefik's own services (a name ending in @internal). Only the instance administrator can save a file that does",
	);
};

// The Traefik file browser needs traefikFiles.read/write (members get
// read with the canAccessToTraefikFiles grant). The panel host's files stay
// with instance administrators.
const requireTraefikFiles = async (
	ctx: QueryCtx,
	serverId: Id<"servers"> | undefined,
	action: "read" | "write",
) => {
	const scope = await requireHostAccess(ctx, serverId, "member", {
		readOnly: action === "read",
	});
	await requirePermission(ctx, scope.organizationId, "traefikFiles", action);
	return scope;
};

export const listTraefikFiles = mutation({
	args: { serverId: v.optional(v.id("servers")) },
	handler: async (ctx, { serverId }) => {
		const scope = await requireTraefikFiles(ctx, serverId, "read");
		return await enqueueOp(
			ctx,
			scope,
			`traefik-files:${scope.partition}`,
			{ kind: "infra.traefikFiles", serverId, op: "list" },
			{ restricted: true, idempotent: true },
		);
	},
});

export const readTraefikFile = mutation({
	args: { serverId: v.optional(v.id("servers")), path: v.string() },
	handler: async (ctx, { serverId, path }) => {
		const scope = await requireTraefikFiles(ctx, serverId, "read");
		return await enqueueOp(
			ctx,
			scope,
			`traefik-files:${scope.partition}`,
			{
				kind: "infra.traefikFiles",
				serverId,
				op: "read",
				path: validateTraefikPath(path),
			},
			{ restricted: true, idempotent: true },
		);
	},
});

export const writeTraefikFile = mutation({
	args: {
		serverId: v.optional(v.id("servers")),
		path: v.string(),
		content: v.string(),
	},
	handler: async (ctx, { serverId, path, content }) => {
		const scope = await requireTraefikFiles(ctx, serverId, "write");
		if (content.length > MAX_TRAEFIK_FILE) {
			throw new ConvexError("File is too large");
		}
		await assertNoInternalService(
			ctx,
			scope.organizationId,
			validateTraefikPath(path),
			content,
		);
		await requireTraefikStepUp(ctx, scope, validateTraefikPath(path));
		return await enqueueOp(
			ctx,
			scope,
			traefikGroup(scope.partition),
			{
				kind: "infra.traefikFiles",
				serverId,
				op: "write",
				path: validateTraefikPath(path),
			},
			{ restricted: true, input: content, idempotent: true },
		);
	},
});
