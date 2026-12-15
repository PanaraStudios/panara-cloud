import { ConvexError, type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
	type MutationCtx,
	mutation,
	type QueryCtx,
	query,
} from "./_generated/server";
import { getRootOrganizationId } from "./infra/access";
import { onServerRemoved } from "./infra/cleanup";
import { enqueueOp } from "./infra/hostJobs";
import { recordAudit } from "./lib/audit";
import { enqueueJob } from "./lib/jobs";
import {
	type Access,
	findService,
	hasPermission,
	requirePermission,
	resolvePermissions,
} from "./lib/permissions";
import { serverWorkState } from "./lib/serverState";
import { requireRecentStepUp } from "./lib/stepUp";

const MAX_SERVERS = 500;

const serverFields = {
	name: v.string(),
	description: v.optional(v.string()),
	ipAddress: v.string(),
	port: v.number(),
	username: v.string(),
	sshKeyId: v.optional(v.id("sshKeys")),
	serverType: v.union(v.literal("deploy"), v.literal("build")),
	enableDockerCleanup: v.boolean(),
};

const serverFieldsValidator = v.object(serverFields);

const validateFields = async (
	ctx: MutationCtx,
	organizationId: string,
	fields: {
		name: string;
		ipAddress: string;
		port: number;
		username: string;
		sshKeyId?: Id<"sshKeys">;
	},
) => {
	if (!fields.name.trim()) throw new ConvexError("Name is required");
	if (!fields.ipAddress.trim()) throw new ConvexError("Address is required");
	if (
		!Number.isInteger(fields.port) ||
		fields.port < 1 ||
		fields.port > 65535
	) {
		throw new ConvexError("Port must be between 1 and 65535");
	}
	if (!/^[a-z_][a-z0-9_-]*$/i.test(fields.username)) {
		throw new ConvexError("Invalid SSH username");
	}
	if (fields.sshKeyId) {
		const key = await ctx.db.get("sshKeys", fields.sshKeyId);
		if (!key || key.organizationId !== organizationId) {
			throw new ConvexError("SSH key not found");
		}
	}
};

// Opening a server (its page, address, SSH user, key and check results)
// takes server.read, which owners and admins hold and no member grant gives.
const requireServerRead = async (
	ctx: QueryCtx,
	server: Pick<Doc<"servers">, "organizationId">,
) => {
	const access = await resolvePermissions(ctx, server.organizationId);
	if (!hasPermission(access, "server", "read")) {
		throw new ConvexError("You don't have access to this server");
	}
	return access;
};

// The organization's servers. Takes server.read: without it the list is
// empty, and `listNames` gives the names a member may see.
export const list = query({
	args: { organizationId: v.string() },
	handler: async (ctx, { organizationId }) => {
		const access = await resolvePermissions(ctx, organizationId);
		if (!hasPermission(access, "server", "read")) return [];
		return await ctx.db
			.query("servers")
			.withIndex("by_organizationId", (q) =>
				q.eq("organizationId", organizationId),
			)
			.take(MAX_SERVERS);
	},
});

// Grants are capped at 2000 services; the newest are the ones still in use.
const MAX_GRANTED_SERVICES = 500;

// The servers a member's own services run or build on.
const serversOfGrantedServices = async (
	ctx: QueryCtx,
	organizationId: string,
	scope: NonNullable<Access["scope"]>,
) => {
	const ids = new Set<string>();
	for (const serviceId of [...scope.services].slice(-MAX_GRANTED_SERVICES)) {
		const service = await findService(ctx, serviceId);
		if (!service || service.row.organizationId !== organizationId) continue;
		if (service.row.serverId) ids.add(service.row.serverId);
		if (service.kind === "application" && service.row.buildServerId) {
			ids.add(service.row.buildServerId);
		}
	}
	return ids;
};

// Servers by name, for pickers and a service's own page: id, name, type and
// whether the server can take work (`state`), nothing else. With server.read
// or service.create it lists every server of the organization; otherwise the
// servers the caller's own services run or build on. The address is included
// only with server.read.
export const listNames = query({
	args: { organizationId: v.string() },
	handler: async (ctx, { organizationId }) => {
		const access = await resolvePermissions(ctx, organizationId);
		const servers = await ctx.db
			.query("servers")
			.withIndex("by_organizationId", (q) =>
				q.eq("organizationId", organizationId),
			)
			.take(MAX_SERVERS);
		const canRead = hasPermission(access, "server", "read");
		// A member who may create services may place one on, or move one to,
		// any server of the organization: there are no per-server grants.
		const all = canRead || hasPermission(access, "service", "create");
		const own =
			access.scope && !all
				? await serversOfGrantedServices(ctx, organizationId, access.scope)
				: null;
		return servers
			.filter((server) => !own || own.has(server._id))
			.map((server) => ({
				_id: server._id,
				name: server.name,
				serverType: server.serverType,
				state: serverWorkState(server),
				ipAddress: canRead ? server.ipAddress : null,
			}));
	},
});

// Includes the attached key's public half so
// the setup screen can show the authorized_keys line.
export const get = query({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) return null;
		await requireServerRead(ctx, server);
		const key = server.sshKeyId
			? await ctx.db.get("sshKeys", server.sshKeyId)
			: null;
		return {
			...server,
			sshKey: key ? { name: key.name, publicKey: key.publicKey } : null,
		};
	},
});

const MAX_SERVICES_PER_KIND = 200;

// What still runs on (or builds on) a server,
// so it can be cleaned up before the server is removed.
export const services = query({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) return [];
		await requireServerRead(ctx, server);
		const [applications, builds, compose, databases] = await Promise.all([
			ctx.db
				.query("applications")
				.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
				.take(MAX_SERVICES_PER_KIND),
			ctx.db
				.query("applications")
				.withIndex("by_buildServerId", (q) => q.eq("buildServerId", serverId))
				.take(MAX_SERVICES_PER_KIND),
			ctx.db
				.query("compose")
				.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
				.take(MAX_SERVICES_PER_KIND),
			ctx.db
				.query("databases")
				.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
				.take(MAX_SERVICES_PER_KIND),
		]);
		const seen = new Set<string>();
		const result: {
			type: "application" | "compose" | Doc<"databases">["engine"];
			id: string;
			name: string;
			projectId: Id<"projects">;
			environmentId: Id<"environments">;
		}[] = [];
		for (const app of [...applications, ...builds]) {
			if (seen.has(app._id)) continue;
			seen.add(app._id);
			result.push({
				type: "application",
				id: app._id,
				name: app.name,
				projectId: app.projectId,
				environmentId: app.environmentId,
			});
		}
		for (const row of compose) {
			result.push({
				type: "compose",
				id: row._id,
				name: row.name,
				projectId: row.projectId,
				environmentId: row.environmentId,
			});
		}
		for (const db of databases) {
			result.push({
				type: db.engine,
				id: db._id,
				name: db.name,
				projectId: db.projectId,
				environmentId: db.environmentId,
			});
		}
		return result;
	},
});

export const insertServer = async (
	ctx: MutationCtx,
	organizationId: string,
	fields: Infer<typeof serverFieldsValidator>,
) => {
	await validateFields(ctx, organizationId, fields);
	return await ctx.db.insert("servers", {
		organizationId,
		...fields,
		name: fields.name.trim(),
		ipAddress: fields.ipAddress.trim(),
		buildsConcurrency: 1,
		serverStatus: "active",
	});
};

// Adds a server. `enableDockerCleanup` is the nightly Docker clean-up; it
// also removes containers, images and networks Panara Cloud did not create,
// so it is off unless passed as true.
export const create = mutation({
	args: {
		organizationId: v.string(),
		...serverFields,
		enableDockerCleanup: v.optional(v.boolean()),
	},
	handler: async (ctx, { organizationId, ...fields }) => {
		await requirePermission(ctx, organizationId, "server", "create");
		// A new server is a machine the organization's saved credentials can
		// be sent to: registry and destination tests take any of its servers,
		// and so do new services. It asks like moving a server.
		await requireRecentStepUp(ctx, organizationId);
		const serverId = await insertServer(ctx, organizationId, {
			...fields,
			enableDockerCleanup: fields.enableDockerCleanup ?? false,
		});
		await recordAudit(ctx, {
			action: "server.create",
			organizationId,
			target: { type: "server", id: serverId, name: fields.name.trim() },
			details: { ipAddress: fields.ipAddress.trim() },
		});
		return serverId;
	},
});

// Whether any service of the organization runs or builds on the server.
const hostsServicesOf = async (
	ctx: MutationCtx,
	serverId: Id<"servers">,
	organizationId: string,
): Promise<boolean> => {
	return (
		(await ctx.db
			.query("applications")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.filter((q) => q.eq(q.field("organizationId"), organizationId))
			.first()) !== null ||
		(await ctx.db
			.query("applications")
			.withIndex("by_buildServerId", (q) => q.eq("buildServerId", serverId))
			.filter((q) => q.eq(q.field("organizationId"), organizationId))
			.first()) !== null ||
		(await ctx.db
			.query("compose")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.filter((q) => q.eq(q.field("organizationId"), organizationId))
			.first()) !== null ||
		(await ctx.db
			.query("databases")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.filter((q) => q.eq(q.field("organizationId"), organizationId))
			.first()) !== null
	);
};

// A new address, port, user or SSH key (or a forgotten host key, which
// makes the agent trust whatever answers next) changes which machine the
// server's jobs run on. It asks for a step-up whenever the server's
// organization has "Confirm identity for dangerous actions" on, and also
// under the root organization's setting when any root organization service
// runs or builds there: moving where a root service runs always asks.
const requireConnectionChange = async (
	ctx: MutationCtx,
	server: Doc<"servers">,
	changed: string,
) => {
	await requireRecentStepUp(ctx, server.organizationId);
	const root = await getRootOrganizationId(ctx);
	if (
		root &&
		root !== server.organizationId &&
		(await hostsServicesOf(ctx, server._id, root))
	) {
		await requireRecentStepUp(ctx, root);
	}
	await recordAudit(ctx, {
		action: changed === "host key" ? "server.host_key_reset" : "server.update",
		organizationId: server.organizationId,
		target: { type: "server", id: server._id, name: server.name },
		...(changed === "host key" ? {} : { details: { changed } }),
	});
};

export const update = mutation({
	args: { serverId: v.id("servers"), ...serverFields },
	handler: async (ctx, { serverId, ...fields }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		await requirePermission(ctx, server.organizationId, "server", "create");
		if (server.serverStatus === "inactive") {
			throw new ConvexError("Server is inactive");
		}
		await validateFields(ctx, server.organizationId, fields);
		const ipAddress = fields.ipAddress.trim();
		const moved = ipAddress !== server.ipAddress || fields.port !== server.port;
		const changed = [
			moved && ipAddress !== server.ipAddress ? "address" : null,
			fields.port !== server.port ? "port" : null,
			fields.username !== server.username ? "user" : null,
			fields.sshKeyId !== server.sshKeyId ? "SSH key" : null,
		].filter((field) => field !== null);
		if (changed.length > 0) {
			await requireConnectionChange(ctx, server, changed.join(", "));
		}
		await ctx.db.patch("servers", serverId, {
			...fields,
			name: fields.name.trim(),
			ipAddress,
			// A new address is a new machine: its key is learned again.
			...(moved ? { sshHostKey: undefined } : {}),
		});
	},
});

// After a server is reinstalled its SSH host key changes and the agent
// refuses to connect; this forgets the old key so the next connection
// records the new one.
export const resetHostKey = mutation({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		await requirePermission(ctx, server.organizationId, "server", "create");
		await requireConnectionChange(ctx, server, "host key");
		await ctx.db.patch("servers", serverId, { sshHostKey: undefined });
	},
});

export const setBuildsConcurrency = mutation({
	args: { serverId: v.id("servers"), buildsConcurrency: v.number() },
	handler: async (ctx, { serverId, buildsConcurrency }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		await requirePermission(ctx, server.organizationId, "server", "create");
		if (
			!Number.isInteger(buildsConcurrency) ||
			buildsConcurrency < 1 ||
			buildsConcurrency > 100
		) {
			throw new ConvexError("Builds concurrency must be between 1 and 100");
		}
		await ctx.db.patch("servers", serverId, { buildsConcurrency });
	},
});

export const remove = mutation({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) return;
		await requirePermission(ctx, server.organizationId, "server", "delete");
		await requireRecentStepUp(ctx, server.organizationId);
		const active = await ctx.db
			.query("jobs")
			.withIndex("by_partition_and_status", (q) =>
				q.eq("partition", serverId).eq("status", "running"),
			)
			.first();
		if (active) {
			throw new ConvexError("Server has running jobs; wait for them to finish");
		}
		const inUse =
			(await ctx.db
				.query("applications")
				.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
				.first()) ??
			(await ctx.db
				.query("applications")
				.withIndex("by_buildServerId", (q) => q.eq("buildServerId", serverId))
				.first()) ??
			(await ctx.db
				.query("compose")
				.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
				.first()) ??
			(await ctx.db
				.query("databases")
				.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
				.first());
		if (inUse) {
			throw new ConvexError(
				`Server still runs "${inUse.name}"; move or delete its services first`,
			);
		}
		await ctx.db.delete("servers", serverId);
		await onServerRemoved(ctx, server);
		await ctx.scheduler.runAfter(0, internal.live.cleanup.removeForServer, {
			serverId,
		});
		await ctx.scheduler.runAfter(
			0,
			internal.platform.schedules.removeForTarget,
			{
				targetId: serverId,
			},
		);
		const vectorTargets = await ctx.db
			.query("vectorTargets")
			.withIndex("by_organizationId", (q) =>
				q.eq("organizationId", server.organizationId),
			)
			.take(500);
		for (const target of vectorTargets) {
			if (target.serverId === serverId) {
				await ctx.db.delete("vectorTargets", target._id);
			}
		}
		await recordAudit(ctx, {
			action: "server.delete",
			organizationId: server.organizationId,
			target: { type: "server", id: serverId, name: server.name },
			details: { ipAddress: server.ipAddress },
		});
	},
});

export const validate = mutation({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		const { userId } = await requirePermission(
			ctx,
			server.organizationId,
			"server",
			"read",
		);
		if (!server.sshKeyId) {
			throw new ConvexError("Attach an SSH key before validating the server");
		}
		if (server.serverStatus === "inactive") {
			throw new ConvexError("Server is inactive");
		}
		return await enqueueJob(ctx, {
			organizationId: server.organizationId,
			partition: serverId,
			group: `server:${serverId}`,
			spec: { kind: "server.validate", serverId },
			idempotent: true,
			maxAttempts: 3,
			requestedBy: userId,
		});
	},
});

// Server status. An inactive server keeps its services (shown with
// a red server badge) but can't be updated, set up or cleaned until it is
// active again.
export const setStatus = mutation({
	args: {
		serverId: v.id("servers"),
		serverStatus: v.union(v.literal("active"), v.literal("inactive")),
	},
	handler: async (ctx, { serverId, serverStatus }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		await requirePermission(ctx, server.organizationId, "server", "create");
		await ctx.db.patch("servers", serverId, { serverStatus });
	},
});

const MAX_SETUP_SCRIPT = 256 * 1024;

// The server's custom setup script; null means the
// default script runs.
export const getSetupScript = query({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) return null;
		await requireServerRead(ctx, server);
		const row = await ctx.db
			.query("serverSetupScripts")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.unique();
		return row?.script ?? null;
	},
});

// An empty script goes back to the default.
export const setSetupScript = mutation({
	args: { serverId: v.id("servers"), script: v.string() },
	handler: async (ctx, { serverId, script }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		await requirePermission(ctx, server.organizationId, "server", "create");
		if (script.length > MAX_SETUP_SCRIPT) {
			throw new ConvexError("Script is too large");
		}
		await requireRecentStepUp(ctx, server.organizationId);
		await recordAudit(ctx, {
			action: "server.setup_script_update",
			organizationId: server.organizationId,
			target: { type: "server", id: serverId, name: server.name },
			details: { reset: !script.trim() },
		});
		const row = await ctx.db
			.query("serverSetupScripts")
			.withIndex("by_serverId", (q) => q.eq("serverId", serverId))
			.unique();
		if (!script.trim()) {
			if (row) await ctx.db.delete("serverSetupScripts", row._id);
		} else if (row) {
			await ctx.db.patch("serverSetupScripts", row._id, { script });
		} else {
			await ctx.db.insert("serverSetupScripts", {
				organizationId: server.organizationId,
				serverId,
				script,
			});
		}
	},
});

// The default setup script. The script is built by the agent, so
// this queues a job whose result (snapshots.opResult) is the script text.
export const requestDefaultSetupScript = mutation({
	args: { serverId: v.id("servers") },
	handler: async (ctx, { serverId }) => {
		const server = await ctx.db.get("servers", serverId);
		if (!server) throw new ConvexError("Server not found");
		const { userId } = await requirePermission(
			ctx,
			server.organizationId,
			"server",
			"read",
		);
		return await enqueueOp(
			ctx,
			{ organizationId: server.organizationId, partition: serverId, userId },
			`setupScript:${serverId}`,
			{ kind: "infra.setupScript", serverId },
			{ restricted: false, idempotent: true },
		);
	},
});
