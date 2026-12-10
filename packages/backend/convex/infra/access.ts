import { ConvexError } from "convex/values";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
	type Caller,
	type Role,
	requireCaller,
	requireMember,
} from "../lib/access";
import { recordAudit } from "../lib/audit";
import { requireRecentStepUp } from "../lib/stepUp";
import { LOCAL_PARTITION } from "../tables/core";

// Convex hands mutations a writer and queries a reader.
const isWriteContext = (ctx: QueryCtx) =>
	typeof (ctx.db as { insert?: unknown }).insert === "function";

// The panel host and instance-wide settings belong to no single organization.
// They are managed by the owner or admins of the instance's root
// organization. It is pinned in instanceRoot: the instance administrator's
// oldest membership when it was first pinned (any mutation that asks pins
// it, and so do the member triggers in auth.ts), so creating, joining or
// leaving organizations never moves it. Before it is pinned (a query on an
// instance upgraded from 0.1.10 or earlier) it is computed the same way,
// and before an instance administrator exists it is the oldest membership.
// A pin whose organization no longer exists (deleted after a rollback to
// 0.1.10, which had no guard) is recomputed.
export const getRootOrganizationId = async (
	ctx: QueryCtx,
): Promise<string | null> => {
	const pinned = await ctx.db.query("instanceRoot").first();
	if (pinned) {
		const organization = await ctx.runQuery(
			components.betterAuth.adapter.findOne,
			{
				model: "organization",
				where: [{ field: "_id", value: pinned.organizationId }],
			},
		);
		if (organization) return pinned.organizationId;
		if (isWriteContext(ctx)) {
			await (ctx as MutationCtx).db.delete("instanceRoot", pinned._id);
		}
	}
	const adminUserId = await ctx.runQuery(
		components.betterAuth.policy.instanceAdminUserId,
		{},
	);
	if (adminUserId) {
		const membership = await ctx.db
			.query("memberships")
			.withIndex("by_userId", (q) => q.eq("userId", adminUserId))
			.order("asc")
			.first();
		if (membership) {
			if (isWriteContext(ctx)) {
				await (ctx as MutationCtx).db.insert("instanceRoot", {
					organizationId: membership.organizationId,
					pinnedAt: Date.now(),
				});
			}
			return membership.organizationId;
		}
	}
	const first = await ctx.db.query("memberships").order("asc").first();
	return first?.organizationId ?? null;
};

export const ROOT_MEMBERSHIP_KEPT =
	"The instance administrator stays an owner or admin of the Panara Cloud server's organization";
export const ROOT_ORGANIZATION_KEPT =
	"The Panara Cloud server's organization cannot be deleted";

// Whether the organization is the root of an instance that has an
// instance administrator: it can't be deleted.
export const isProtectedRootOrganization = async (
	ctx: QueryCtx,
	organizationId: string,
): Promise<boolean> =>
	(await ctx.runQuery(components.betterAuth.policy.instanceAdminUserId, {})) !==
		null && organizationId === (await getRootOrganizationId(ctx));

// Whether a membership is the instance administrator's in the root
// organization: it can't be removed, left or demoted to member.
export const isRootAdminMembership = async (
	ctx: QueryCtx,
	organizationId: string,
	userId: string,
): Promise<boolean> =>
	organizationId === (await getRootOrganizationId(ctx)) &&
	userId ===
		(await ctx.runQuery(components.betterAuth.policy.instanceAdminUserId, {}));

// Whether the caller is the instance administrator: an owner or admin of
// the root organization. It asks for no step-up, so it is only for reads and
// for callers that merely branch on the answer.
export const checkInstanceAdmin = async (
	ctx: QueryCtx,
	denied = "Requires an instance administrator",
): Promise<{ userId: string; organizationId: string }> => {
	await requireCaller(ctx);
	const organizationId = await getRootOrganizationId(ctx);
	if (!organizationId) throw new ConvexError("Instance is not initialized");
	const { userId } = await requireMember(ctx, organizationId, "admin").catch(
		() => {
			throw new ConvexError(denied);
		},
	);
	return { userId, organizationId };
};

export type InstanceAdminOptions = {
	// The message for a caller who is not the instance administrator.
	denied?: string;
	// A query that authorizes an action's write (the action reaches the
	// guard through ctx.runQuery, so the context alone can't tell).
	write?: boolean;
	// A mutation that changes nothing on the host or in the instance's
	// settings: it only queues a job that reads.
	readOnly?: boolean;
	// What the write changes, for the audit log ("instance.update"). Writers
	// that record a more specific event of their own leave it out.
	change?: string;
};

// The guard for everything that needs the instance administrator. Every
// write (any mutation, and the queries actions authorize through) also
// needs a recent step-up when the root organization has "Confirm identity
// for dangerous actions" on; reads never ask.
export const requireInstanceAdmin = async (
	ctx: QueryCtx,
	options: InstanceAdminOptions = {},
): Promise<{ userId: string; organizationId: string }> => {
	const admin = await checkInstanceAdmin(ctx, options.denied);
	if (options.readOnly || !(options.write || isWriteContext(ctx))) {
		return admin;
	}
	await requireRecentStepUp(ctx, admin.organizationId);
	// A mutation is atomic: the row is only kept when the change is.
	if (options.change && isWriteContext(ctx)) {
		await recordAudit(ctx as MutationCtx, {
			action: "instance.update",
			organizationId: admin.organizationId,
			target: { type: "instance", name: "Panara Cloud server" },
			details: { what: options.change },
		});
	}
	return admin;
};

// The powers of the instance administrator's own account (other users'
// accounts, instance email). An API key carries them only when it belongs to
// the root organization, like every other instance-level operation.
export const isInstanceAdministrator = async (
	ctx: QueryCtx,
	caller: Caller,
): Promise<boolean> => {
	const isAdmin = await ctx.runQuery(
		components.betterAuth.policy.isInstanceAdmin,
		{ userId: caller.userId },
	);
	if (!isAdmin || !caller.apiKey) return isAdmin;
	return caller.apiKey.organizationId === (await getRootOrganizationId(ctx));
};

// Rows an organization keeps on a host (certificates, networks, sandboxes,
// the Vector agent): on the panel host (no serverId) only the instance
// administrator, acting for the root organization, may manage them.
export const assertPanelHostAllowed = async (
	ctx: QueryCtx,
	organizationId: string,
	serverId: Id<"servers"> | undefined,
	options: InstanceAdminOptions = {},
) => {
	if (serverId) return;
	const { organizationId: root } = await requireInstanceAdmin(ctx, options);
	if (root !== organizationId) {
		throw new ConvexError(
			"Only the instance administrator can manage the Panara Cloud server",
		);
	}
};

export type HostScope = {
	userId: string;
	organizationId: string;
	serverId: Id<"servers"> | undefined;
	partition: string;
	server: Doc<"servers"> | null;
};

// Authorizes an operation on a host: a server of the caller's organization,
// or the panel host (no serverId) for instance administrators.
export const requireHostAccess = async (
	ctx: QueryCtx,
	serverId: Id<"servers"> | undefined,
	role: Role,
	options: InstanceAdminOptions = {},
): Promise<HostScope> => {
	if (!serverId) {
		const { userId, organizationId } = await requireInstanceAdmin(ctx, options);
		return {
			userId,
			organizationId,
			serverId: undefined,
			partition: LOCAL_PARTITION,
			server: null,
		};
	}
	const server = await ctx.db.get("servers", serverId);
	if (!server) throw new ConvexError("Server not found");
	const { userId } = await requireMember(ctx, server.organizationId, role);
	return {
		userId,
		organizationId: server.organizationId,
		serverId,
		partition: serverId,
		server,
	};
};

export const partitionOf = (serverId: Id<"servers"> | undefined): string =>
	serverId ?? LOCAL_PARTITION;
