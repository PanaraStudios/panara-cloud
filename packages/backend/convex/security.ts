import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import {
	getRootOrganizationId,
	ROOT_MEMBERSHIP_KEPT,
	ROOT_ORGANIZATION_KEPT,
} from "./infra/access";
import { refuseApiKeyForPeople, requireMember, toRole } from "./lib/access";
import { organizationName, recordAudit } from "./lib/audit";
import { requirePermission } from "./lib/permissions";
import {
	hasRecentStepUp,
	requireRecentStepUp,
	signedInRecently,
	stepUpEnabled,
} from "./lib/stepUp";

// An organization's security settings, for every member: the web app
// explains why it asks them to confirm their identity.
export const settings = query({
	args: { organizationId: v.string() },
	returns: v.object({ requireStepUp: v.boolean() }),
	handler: async (ctx, { organizationId }) => {
		await requireMember(ctx, organizationId);
		return { requireStepUp: await stepUpEnabled(ctx, organizationId) };
	},
});

// "Confirm identity for dangerous actions". Owners and admins change it,
// and only right after confirming their own identity: turning it off is
// what an attacker holding a session would do first, and turning it on
// proves the admin has a way to confirm.
export const setRequireStepUp = mutation({
	args: { organizationId: v.string(), enabled: v.boolean() },
	returns: v.null(),
	handler: async (ctx, { organizationId, enabled }) => {
		await refuseApiKeyForPeople(ctx);
		await requirePermission(ctx, organizationId, "organization", "update");
		await requireRecentStepUp(ctx, organizationId, { always: true });
		const existing = await ctx.db
			.query("organizationSecurity")
			.withIndex("by_organizationId", (q) =>
				q.eq("organizationId", organizationId),
			)
			.first();
		if ((existing?.requireStepUp === true) === enabled) return null;
		if (existing) {
			await ctx.db.patch("organizationSecurity", existing._id, {
				requireStepUp: enabled,
			});
		} else {
			await ctx.db.insert("organizationSecurity", {
				organizationId,
				requireStepUp: enabled,
			});
		}
		await recordAudit(ctx, {
			action: "organization.security_update",
			organizationId,
			target: {
				type: "organization",
				id: organizationId,
				name: await organizationName(ctx, organizationId),
			},
			details: { requireStepUp: enabled },
		});
		return null;
	},
});

// Better Auth's organization endpoints, checked before they run
// (lib/authSecurity.ts): the root organization can't be deleted, the
// instance administrator can't leave it, be removed from it or be demoted
// to member there (the member triggers in auth.ts refuse the same writes
// whatever asks for them), and a new organization asks for the step-up
// under the root organization's setting.
export const rootOrganizationGuard = internalQuery({
	args: {
		path: v.string(),
		organizationId: v.optional(v.string()),
		member: v.optional(v.string()),
		role: v.optional(v.array(v.string())),
		userId: v.string(),
		sessionId: v.string(),
	},
	returns: v.union(
		v.null(),
		v.object({ stepUp: v.string() }),
		v.object({ refused: v.string() }),
	),
	handler: async (ctx, args) => {
		const root = await getRootOrganizationId(ctx);
		if (!root) return null;
		if (args.path === "/organization/create") {
			// Only the instance administrator may create organizations
			// (authOptions.ts), and they always stay an owner or admin of the
			// root, so its setting is one they can satisfy. Anyone else is
			// refused by Better Auth, not asked for a root step-up they
			// couldn't give.
			const admin = await ctx.runQuery(
				components.betterAuth.policy.instanceAdminUserId,
				{},
			);
			if (args.userId !== admin) return null;
			const caller = { sessionId: args.sessionId, userId: args.userId };
			const confirmed =
				!(await stepUpEnabled(ctx, root)) ||
				(await hasRecentStepUp(ctx, caller, root)) ||
				(await signedInRecently(ctx, caller));
			return confirmed ? null : { stepUp: root };
		}
		if (args.organizationId !== root) return null;
		const admin = await ctx.runQuery(
			components.betterAuth.policy.instanceAdminUserId,
			{},
		);
		if (!admin) return null;
		if (args.path === "/organization/delete") {
			return { refused: ROOT_ORGANIZATION_KEPT };
		}
		if (args.path === "/organization/leave") {
			return args.userId === admin ? { refused: ROOT_MEMBERSHIP_KEPT } : null;
		}
		const member = args.member;
		if (!member) return null;
		const target = member.includes("@")
			? (
					await ctx.runQuery(components.betterAuth.users.findByEmail, {
						email: member,
					})
				)?.userId
			: (
					await ctx.db
						.query("memberships")
						.withIndex("by_memberId", (q) => q.eq("memberId", member))
						.unique()
				)?.userId;
		if (target !== admin) return null;
		if (args.path === "/organization/remove-member") {
			return { refused: ROOT_MEMBERSHIP_KEPT };
		}
		const demoted = (args.role ?? []).every(
			(role) => toRole(role) === "member",
		);
		return args.path === "/organization/update-member-role" && demoted
			? { refused: ROOT_MEMBERSHIP_KEPT }
			: null;
	},
});

// Operator recovery, CLI only (packages/backend/README.md):
// npx convex run security:transferInstanceAdmin '{"email":"..."}'
// The panel's organization doesn't move with the instance administrator,
// so the new one must already be an owner or admin there.
export const transferInstanceAdmin = internalMutation({
	args: { email: v.string() },
	returns: v.null(),
	handler: async (ctx, { email }) => {
		const root = await getRootOrganizationId(ctx);
		const user = await ctx.runQuery(components.betterAuth.users.findByEmail, {
			email,
		});
		const membership =
			root && user
				? await ctx.db
						.query("memberships")
						.withIndex("by_organizationId_and_userId", (q) =>
							q.eq("organizationId", root).eq("userId", user.userId),
						)
						.unique()
				: null;
		if (
			!membership ||
			membership.deactivated ||
			toRole(membership.role) === "member"
		) {
			throw new ConvexError(
				"The new instance administrator must be an owner or admin of the Panara Cloud server's organization. Invite them there first.",
			);
		}
		await ctx.runMutation(components.betterAuth.policy.transferInstanceAdmin, {
			email,
		});
		return null;
	},
});
