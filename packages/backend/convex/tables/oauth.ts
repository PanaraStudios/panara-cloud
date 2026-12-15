import { defineTable } from "convex/server";
import { v } from "convex/values";

// Tables 0.2.4 does not have, so a rollback to it keeps working: the old
// schema accepts extra tables and rejects a new field on one it knows. Once a
// release with these tables ships, what a later one needs goes into a new
// table, never a new field here.
//
// The panel's OAuth authorization server for MCP clients (platform/oauth.ts,
// platform/lib/oauthHttp.ts). Secrets (client secrets, codes, tokens) are
// stored as SHA-256 only.

export const oauthClientSource = v.union(
	// Registered with POST /api/oauth/register (RFC 7591).
	v.literal("registered"),
	// A client ID metadata document fetched from its https client_id.
	v.literal("document"),
);

export const oauthTables = {
	oauthClients: defineTable({
		clientId: v.string(),
		source: oauthClientSource,
		name: v.string(),
		redirectUris: v.array(v.string()),
		clientUri: v.optional(v.string()),
		// Set for a confidential registered client.
		secretHash: v.optional(v.string()),
		// A registered client is deleted at this time unless someone approved
		// it; a document is fetched again after it.
		expiresAt: v.optional(v.number()),
		// When a signed-in user first opened a consent screen for it.
		openedAt: v.optional(v.number()),
		approvedAt: v.optional(v.number()),
	})
		.index("by_clientId", ["clientId"])
		.index("by_expiresAt", ["expiresAt"])
		.index("by_source_and_openedAt", ["source", "openedAt"]),

	// A consent screen being shown: the checked authorization request, bound
	// to the signed-in user who opened it.
	oauthAuthRequests: defineTable({
		userId: v.string(),
		clientId: v.string(),
		clientName: v.string(),
		redirectUri: v.string(),
		state: v.optional(v.string()),
		codeChallenge: v.string(),
		resource: v.string(),
		scopes: v.array(v.string()),
		expiresAt: v.number(),
	}).index("by_expiresAt", ["expiresAt"]),

	// One approved connection: a client acting as one user inside one
	// organization. `apiKeyId` is the apiKeys row it runs as; that row's
	// secret is never issued, and deleting it (any path that deletes API
	// keys) deletes this connection and its tokens.
	oauthGrants: defineTable({
		apiKeyId: v.id("apiKeys"),
		clientId: v.string(),
		clientName: v.string(),
		userId: v.string(),
		organizationId: v.string(),
		scopes: v.array(v.string()),
		resource: v.string(),
		// When the client first redeemed its code; a grant whose code is never
		// redeemed is removed by the cleanup.
		connectedAt: v.optional(v.number()),
	})
		.index("by_apiKeyId", ["apiKeyId"])
		.index("by_organizationId_and_userId", ["organizationId", "userId"])
		.index("by_userId", ["userId"]),

	oauthCodes: defineTable({
		codeHash: v.string(),
		grantId: v.id("oauthGrants"),
		clientId: v.string(),
		redirectUri: v.string(),
		codeChallenge: v.string(),
		resource: v.string(),
		expiresAt: v.number(),
		// Kept after use until it expires, so a second use is recognised.
		redeemedAt: v.optional(v.number()),
	})
		.index("by_codeHash", ["codeHash"])
		.index("by_grantId", ["grantId"])
		.index("by_expiresAt", ["expiresAt"]),

	oauthTokens: defineTable({
		hash: v.string(),
		grantId: v.id("oauthGrants"),
		kind: v.union(v.literal("access"), v.literal("refresh")),
		expiresAt: v.number(),
		// A refresh token that was exchanged; presenting it again revokes the
		// grant, unless it is a quick retry while the newest refresh token
		// issued for it (successorId) is still unused.
		rotatedAt: v.optional(v.number()),
		successorId: v.optional(v.id("oauthTokens")),
		// On a refresh token: the access token issued with it, deleted if a
		// retry abandons this refresh token before it was used.
		accessId: v.optional(v.id("oauthTokens")),
	})
		.index("by_hash", ["hash"])
		.index("by_grantId", ["grantId"])
		.index("by_kind_and_expiresAt", ["kind", "expiresAt"]),
};
