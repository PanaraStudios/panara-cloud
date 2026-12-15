import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import type { Role } from "../../lib/access";
import { loadGrants, permissionsForMember } from "../../lib/permissions";
import { revokeLiveSessions } from "../../live/revoke";

const PAGE = 100;

// The connection an apiKeys row runs (oauthGrants), with its codes and
// tokens. Every path that deletes keys goes through deleteApiKey, so a
// connection ends whenever the key it runs as would.
const deleteOAuthGrantOf = async (
	ctx: MutationCtx,
	apiKeyId: Id<"apiKeys">,
) => {
	const grant = await ctx.db
		.query("oauthGrants")
		.withIndex("by_apiKeyId", (q) => q.eq("apiKeyId", apiKeyId))
		.unique();
	if (!grant) return;
	for (const table of ["oauthTokens", "oauthCodes"] as const) {
		for (;;) {
			const rows = await ctx.db
				.query(table)
				.withIndex("by_grantId", (q) => q.eq("grantId", grant._id))
				.take(PAGE);
			for (const row of rows) await ctx.db.delete(table, row._id);
			if (rows.length < PAGE) break;
		}
	}
	await ctx.db.delete("oauthGrants", grant._id);
};

export const deleteApiKey = async (
	ctx: MutationCtx,
	apiKeyId: Id<"apiKeys">,
) => {
	const counter = await ctx.db
		.query("apiRateLimits")
		.withIndex("by_key", (q) => q.eq("key", apiKeyId))
		.unique();
	if (counter) await ctx.db.delete("apiRateLimits", counter._id);
	await revokeLiveSessions(ctx, { apiKeyId });
	const access = await ctx.db
		.query("apiKeySandboxAccess")
		.withIndex("by_apiKeyId", (q) => q.eq("apiKeyId", apiKeyId))
		.first();
	if (access) await ctx.db.delete("apiKeySandboxAccess", access._id);
	await deleteOAuthGrantOf(ctx, apiKeyId);
	await ctx.db.delete("apiKeys", apiKeyId);
};

// A key acts as its user inside one organization. When that membership ends,
// or the account is deactivated or deleted, its keys go with it: left in
// place, a key would come back to life with whatever role a later
// invitation gives. Keys and the rows behind OAuth connections have separate
// limits, so this reads page after page until none is left.
export const deleteApiKeysOf = async (
	ctx: MutationCtx,
	userId: string,
	organizationId: string,
) => {
	for (;;) {
		const keys = await ctx.db
			.query("apiKeys")
			.withIndex("by_organizationId_and_userId", (q) =>
				q.eq("organizationId", organizationId).eq("userId", userId),
			)
			.take(PAGE);
		for (const key of keys) await deleteApiKey(ctx, key._id);
		if (keys.length < PAGE) return;
	}
};

// For a change of role or grants: a member left without the "Access to API"
// permission loses their keys of that organization, so granting it again
// starts with none instead of reviving the old ones.
export const deleteApiKeysWithoutAccess = async (
	ctx: MutationCtx,
	userId: string,
	organizationId: string,
	role: Role,
) => {
	const grants = await loadGrants(ctx, organizationId, userId);
	if (permissionsForMember(role, grants).api.read) return;
	await deleteApiKeysOf(ctx, userId, organizationId);
};
