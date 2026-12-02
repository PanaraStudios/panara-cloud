import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { type Role, requireMember } from "../lib/access";
import { requirePermission } from "../lib/permissions";

export const canUseProvider = (
	provider: Doc<"gitProviders">,
	userId: string,
	role: Role,
): boolean =>
	role !== "member" ||
	provider.userId === userId ||
	provider.sharedWithOrganization;

// Using a provider (listing repositories, picking it as a source) is open to
// admins, its creator, and everyone when it is shared with the organization.
export const loadProviderForUse = async (
	ctx: QueryCtx,
	gitProviderId: Id<"gitProviders">,
) => {
	const provider = await ctx.db.get("gitProviders", gitProviderId);
	if (!provider) throw new ConvexError("Git provider not found");
	const { userId, role } = await requireMember(ctx, provider.organizationId);
	if (!canUseProvider(provider, userId, role)) {
		throw new ConvexError("You don't have access to this git provider");
	}
	return { provider, userId, role };
};

// Changing a provider or (re)authorizing it needs gitProviders.create
// (members get it with the "Access to Git Providers" grant); members only
// manage the providers they created.
export const loadProviderForManage = async (
	ctx: QueryCtx,
	gitProviderId: Id<"gitProviders">,
) => {
	const provider = await ctx.db.get("gitProviders", gitProviderId);
	if (!provider) throw new ConvexError("Git provider not found");
	const { userId, role } = await requirePermission(
		ctx,
		provider.organizationId,
		"gitProviders",
		"create",
	);
	if (role === "member" && provider.userId !== userId) {
		throw new ConvexError("You can only manage your own Git providers");
	}
	return { provider, userId, role };
};

// How the audit log names a provider.
export const providerTarget = (provider: Doc<"gitProviders">) => ({
	type: provider.providerType,
	id: provider._id,
	name: provider.name,
});
