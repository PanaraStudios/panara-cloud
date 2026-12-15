import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
	type ActionCtx,
	action,
	internalMutation,
	internalQuery,
	type MutationCtx,
	mutation,
	type QueryCtx,
	query,
} from "../_generated/server";
import { requireMember, requireUserId } from "../lib/access";
import { recordAudit } from "../lib/audit";
import { sha256Hex } from "../lib/crypto";
import {
	loadGrants,
	permissionsForMember,
	requirePermission,
} from "../lib/permissions";
import { requireRecentStepUp } from "../lib/stepUp";
import { type ApiKeyAuthResult, failedKey, useApiKey } from "./apiKeys";
import { deleteApiKey } from "./lib/apiKeyRows";
import {
	ACCESS_TOKEN_TTL_MS,
	AUTH_REQUEST_TTL_MS,
	CLIENT_ID_PREFIX,
	CODE_CHALLENGE,
	CODE_PREFIX,
	CODE_TTL_MS,
	EXPIRED_ACCESS_TOKEN_KEPT_MS,
	isLoopbackRedirect,
	isMetadataDocumentUrl,
	issuer,
	MAX_GRANTS_PER_USER,
	MAX_STATE_LENGTH,
	mcpResource,
	networksOf,
	normalizeGrantedScopes,
	parseScope,
	REFRESH_RETRY_GRACE_MS,
	REFRESH_TOKEN_TTL_MS,
	REGISTRATION_TTL_MS,
	ROTATED_TOKEN_KEPT_MS,
	randomToken,
	redirectHost,
	SCOPE_SANDBOX,
	sameResource,
	scopeString,
	withQuery,
} from "./lib/oauth";
import type { Client } from "./lib/oauthDocument";

// The panel's OAuth authorization server for MCP clients (claude.ai,
// ChatGPT and other connectors): the consent page's functions, the
// connections list, and the token steps the HTTP endpoints
// (lib/oauthHttp.ts) run. A connection runs as an apiKeys row whose secret
// is never issued, so every tool call takes the API key path through the
// gateway.

export const oauthLimiter = new RateLimiter(components.rateLimiter, {
	// Narrowest network first (lib/oauth.ts networksOf).
	registrationsPerNetwork: {
		kind: "token bucket",
		rate: 20,
		period: 10 * MINUTE,
		capacity: 30,
	},
	registrationsPerWideNetwork: {
		kind: "token bucket",
		rate: 60,
		period: 10 * MINUTE,
		capacity: 100,
	},
	registrationsPerProvider: {
		kind: "token bucket",
		rate: 120,
		period: 10 * MINUTE,
		capacity: 200,
	},
	// Past this rate a registration still succeeds, but replaces the oldest
	// one nobody has opened, so storage stays bounded and spending the
	// bucket locks no one out.
	registrations: {
		kind: "token bucket",
		rate: 600,
		period: 10 * MINUTE,
		capacity: 1000,
	},
	consentScreensPerUser: { kind: "fixed window", rate: 30, period: MINUTE },
});

const NETWORK_BUCKETS = [
	"registrationsPerNetwork",
	"registrationsPerWideNetwork",
	"registrationsPerProvider",
] as const;

const MAX_LISTED_ORGANIZATIONS = 100;
const BATCH = 200;
const toClient = (row: Doc<"oauthClients">): Client => ({
	clientId: row.clientId,
	source: row.source,
	name: row.name,
	redirectUris: row.redirectUris,
	...(row.clientUri ? { clientUri: row.clientUri } : {}),
});

export const clientById = internalQuery({
	args: { clientId: v.string() },
	handler: async (ctx, { clientId }) =>
		await ctx.db
			.query("oauthClients")
			.withIndex("by_clientId", (q) => q.eq("clientId", clientId))
			.unique(),
});

export const saveClientDocument = internalMutation({
	args: {
		clientId: v.string(),
		name: v.string(),
		redirectUris: v.array(v.string()),
		clientUri: v.optional(v.string()),
		expiresAt: v.number(),
	},
	handler: async (ctx, args) => {
		const existing = await ctx.db
			.query("oauthClients")
			.withIndex("by_clientId", (q) => q.eq("clientId", args.clientId))
			.unique();
		if (existing && existing.source !== "document") return;
		const row = { ...args, source: "document" as const };
		if (existing) await ctx.db.replace("oauthClients", existing._id, row);
		else await ctx.db.insert("oauthClients", row);
	},
});

const resolveClient = async (
	ctx: ActionCtx,
	clientId: string,
): Promise<Client | { error: string }> => {
	const now = Date.now();
	if (isMetadataDocumentUrl(clientId)) {
		const cached: Doc<"oauthClients"> | null = await ctx.runQuery(
			internal.platform.oauth.clientById,
			{
				clientId,
			},
		);
		if (
			cached?.source === "document" &&
			cached.expiresAt !== undefined &&
			cached.expiresAt > now
		) {
			return toClient(cached);
		}
		const fetched: { client: Client; expiresAt: number } | { error: string } =
			await ctx.runAction(internal.platform.oauthNode.fetchDocument, {
				url: clientId,
			});
		if ("error" in fetched) return fetched;
		await ctx.runMutation(internal.platform.oauth.saveClientDocument, {
			clientId,
			name: fetched.client.name,
			redirectUris: fetched.client.redirectUris,
			clientUri: fetched.client.clientUri,
			expiresAt: fetched.expiresAt,
		});
		return fetched.client;
	}
	if (clientId.startsWith(CLIENT_ID_PREFIX)) {
		const row: Doc<"oauthClients"> | null = await ctx.runQuery(
			internal.platform.oauth.clientById,
			{
				clientId,
			},
		);
		if (
			row?.source === "registered" &&
			(row.approvedAt !== undefined ||
				row.expiresAt === undefined ||
				row.expiresAt > now)
		) {
			return toClient(row);
		}
	}
	return { error: "This app is not known to this panel. Add it again." };
};

const usableMemberships = async (ctx: QueryCtx, userId: string) => {
	const memberships = await ctx.db
		.query("memberships")
		.withIndex("by_userId", (q) => q.eq("userId", userId))
		.take(MAX_LISTED_ORGANIZATIONS);
	const usable: { organizationId: string; role: string }[] = [];
	for (const membership of memberships) {
		if (membership.deactivated) continue;
		if (membership.role === "member") {
			const grants = await loadGrants(ctx, membership.organizationId, userId);
			if (!permissionsForMember("member", grants).api.read) continue;
		}
		usable.push({
			organizationId: membership.organizationId,
			role: membership.role,
		});
	}
	return usable;
};

const organizationsForConsent = async (ctx: QueryCtx, userId: string) => {
	const usable = await usableMemberships(ctx, userId);
	const names = await ctx.runQuery(
		components.betterAuth.account.organizations,
		{ organizationIds: usable.map((m) => m.organizationId) },
	);
	const nameOf = new Map(names.map((org) => [org.id, org.name]));
	return usable
		.map((m) => ({
			id: m.organizationId,
			name: nameOf.get(m.organizationId) ?? m.organizationId,
			role: m.role,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
};

// Before anything is fetched for the request: only a user who could connect
// an app gets the panel to fetch an app's metadata document, and only so
// often.
export const startConsent = internalMutation({
	args: {},
	returns: v.boolean(),
	handler: async (ctx) => {
		const userId = await requireUserId(ctx);
		if ((await usableMemberships(ctx, userId)).length === 0) return false;
		const limited = await oauthLimiter.limit(ctx, "consentScreensPerUser", {
			key: userId,
		});
		if (!limited.ok) {
			throw new ConvexError("Too many connection requests; try again shortly");
		}
		return true;
	},
});

export const openRequest = internalMutation({
	args: {
		clientId: v.string(),
		clientName: v.string(),
		redirectUri: v.string(),
		state: v.optional(v.string()),
		codeChallenge: v.string(),
		resource: v.string(),
		scopes: v.array(v.string()),
	},
	handler: async (ctx, args) => {
		const userId = await requireUserId(ctx);
		const client = await ctx.db
			.query("oauthClients")
			.withIndex("by_clientId", (q) => q.eq("clientId", args.clientId))
			.unique();
		const now = Date.now();
		if (client?.source === "registered" && client.approvedAt === undefined) {
			await ctx.db.patch("oauthClients", client._id, {
				openedAt: client.openedAt ?? now,
				expiresAt: Math.max(
					client.expiresAt ?? 0,
					now + 2 * AUTH_REQUEST_TTL_MS,
				),
			});
		}
		const requestId = await ctx.db.insert("oauthAuthRequests", {
			...args,
			userId,
			expiresAt: Date.now() + AUTH_REQUEST_TTL_MS,
		});
		return {
			requestId,
			organizations: await organizationsForConsent(ctx, userId),
		};
	},
});

const consentResult = v.union(
	v.object({
		kind: v.literal("error"),
		message: v.string(),
		returnTo: v.optional(v.object({ url: v.string(), host: v.string() })),
	}),
	v.object({
		kind: v.literal("consent"),
		requestId: v.id("oauthAuthRequests"),
		client: v.object({
			clientId: v.string(),
			name: v.string(),
			source: v.union(v.literal("registered"), v.literal("document")),
			clientUri: v.optional(v.string()),
			redirectUri: v.string(),
			redirectHost: v.string(),
			loopbackOnly: v.boolean(),
		}),
		scopes: v.array(v.string()),
		organizations: v.array(
			v.object({ id: v.string(), name: v.string(), role: v.string() }),
		),
	}),
);

export type ConsentResult = Infer<typeof consentResult>;

// The consent page's first step: checks the authorization request the
// client sent the browser here with. Until the redirect URI is matched to
// the client, a problem is shown on the page and never sent anywhere.
export const prepare = action({
	args: { params: v.record(v.string(), v.string()) },
	returns: consentResult,
	handler: async (ctx, { params }): Promise<ConsentResult> => {
		await requireUserId(ctx);
		const clientId = params.client_id ?? "";
		if (!clientId) {
			return {
				kind: "error" as const,
				message: "The request names no client (client_id is missing).",
			};
		}
		if (!(await ctx.runMutation(internal.platform.oauth.startConsent, {}))) {
			return {
				kind: "error" as const,
				message:
					"None of your organizations lets you use the API. Ask an admin for “Access to API”, then try again.",
			};
		}
		const client = await resolveClient(ctx, clientId);
		if ("error" in client) {
			return { kind: "error" as const, message: client.error };
		}
		const redirectUri = params.redirect_uri ?? "";
		if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
			return {
				kind: "error" as const,
				message:
					"The app asked to return to an address it did not register (redirect_uri), so the request was stopped.",
			};
		}
		const state =
			params.state !== undefined && params.state.length <= MAX_STATE_LENGTH
				? params.state
				: undefined;
		// Never sent there on its own: anyone may register any https address,
		// so an automatic redirect would make the panel an open redirector.
		// The page offers the way back as a button.
		const fail = (error: string, description: string) => ({
			kind: "error" as const,
			message: description,
			returnTo: {
				url: withQuery(redirectUri, {
					error,
					error_description: description,
					state,
					iss: issuer(),
				}),
				host: redirectHost(redirectUri),
			},
		});
		if ((params.state?.length ?? 0) > MAX_STATE_LENGTH) {
			return fail("invalid_request", "state is too long");
		}
		if (params.response_type !== "code") {
			return fail(
				"unsupported_response_type",
				"Only the authorization code flow (response_type=code) is supported",
			);
		}
		if (
			params.code_challenge_method !== "S256" ||
			!CODE_CHALLENGE.test(params.code_challenge ?? "")
		) {
			return fail(
				"invalid_request",
				"PKCE with code_challenge_method=S256 is required",
			);
		}
		const resource = params.resource ?? "";
		if (!sameResource(resource, mcpResource())) {
			return fail(
				"invalid_target",
				`resource must be this panel's MCP server, ${mcpResource()}`,
			);
		}
		const scopes = parseScope(params.scope);
		const {
			requestId,
			organizations,
		}: {
			requestId: Id<"oauthAuthRequests">;
			organizations: { id: string; name: string; role: string }[];
		} = await ctx.runMutation(internal.platform.oauth.openRequest, {
			clientId: client.clientId,
			clientName: client.name,
			redirectUri,
			state,
			codeChallenge: params.code_challenge as string,
			resource: mcpResource(),
			scopes,
		});
		return {
			kind: "consent" as const,
			requestId,
			client: {
				clientId: client.clientId,
				name: client.name,
				source: client.source,
				...(client.clientUri && sameHost(client.clientUri, redirectUri)
					? { clientUri: client.clientUri }
					: {}),
				redirectUri,
				redirectHost: redirectHost(redirectUri),
				loopbackOnly: client.redirectUris.every(isLoopbackRedirect),
			},
			scopes,
			organizations,
		};
	},
});

// client_uri is the app's own claim; it is shown only where the app proves
// the host by receiving the code there.
const sameHost = (a: string, b: string) => {
	try {
		const host = new URL(a).host;
		return host !== "" && host === new URL(b).host;
	} catch {
		return false;
	}
};

const pendingRequest = async (
	ctx: MutationCtx,
	requestId: Id<"oauthAuthRequests">,
	userId: string,
) => {
	const request = await ctx.db.get("oauthAuthRequests", requestId);
	if (
		!request ||
		request.userId !== userId ||
		request.expiresAt <= Date.now()
	) {
		throw new ConvexError(
			"This connection request has expired. Start again from the app.",
		);
	}
	return request;
};

export const grant = internalMutation({
	args: {
		requestId: v.id("oauthAuthRequests"),
		organizationId: v.string(),
		scopes: v.array(v.string()),
		codeHash: v.string(),
	},
	handler: async (ctx, { requestId, organizationId, scopes, codeHash }) => {
		const userId = await requireUserId(ctx);
		const request = await pendingRequest(ctx, requestId, userId);
		await requirePermission(ctx, organizationId, "api", "read");
		await requireRecentStepUp(ctx, organizationId, { always: true });
		const offered = normalizeGrantedScopes(request.scopes);
		const granted = normalizeGrantedScopes(
			scopes.filter((scope) => offered.includes(scope)),
		);
		if (granted.length === 0) {
			throw new ConvexError("Choose at least one permission");
		}
		const existing = await ctx.db
			.query("oauthGrants")
			.withIndex("by_organizationId_and_userId", (q) =>
				q.eq("organizationId", organizationId).eq("userId", userId),
			)
			.take(MAX_GRANTS_PER_USER);
		if (existing.length >= MAX_GRANTS_PER_USER) {
			throw new ConvexError(
				"Connected app limit reached; disconnect an app you no longer use",
			);
		}
		const client = await ctx.db
			.query("oauthClients")
			.withIndex("by_clientId", (q) => q.eq("clientId", request.clientId))
			.unique();
		if (client?.source === "registered" && client.approvedAt === undefined) {
			await ctx.db.patch("oauthClients", client._id, {
				approvedAt: Date.now(),
				expiresAt: undefined,
			});
		}
		await ctx.db.delete("oauthAuthRequests", requestId);
		// The hash of a key the gateway would accept is 64 hex digits; this is
		// not one, so no presented key can ever match it.
		const apiKeyId = await ctx.db.insert("apiKeys", {
			organizationId,
			userId,
			name: `OAuth: ${request.clientName}`,
			prefix: "OAuth",
			hash: `oauth-connection:${codeHash}`,
		});
		const sandbox = granted.includes(SCOPE_SANDBOX);
		if (sandbox) await ctx.db.insert("apiKeySandboxAccess", { apiKeyId });
		const grantId = await ctx.db.insert("oauthGrants", {
			apiKeyId,
			clientId: request.clientId,
			clientName: request.clientName,
			userId,
			organizationId,
			scopes: granted,
			resource: request.resource,
		});
		await ctx.db.insert("oauthCodes", {
			codeHash,
			grantId,
			clientId: request.clientId,
			redirectUri: request.redirectUri,
			codeChallenge: request.codeChallenge,
			resource: request.resource,
			expiresAt: Date.now() + CODE_TTL_MS,
		});
		await recordAudit(ctx, {
			action: "oauth.grant",
			organizationId,
			target: {
				type: "oauthClient",
				id: request.clientId,
				name: request.clientName,
			},
			details: {
				scopes: scopeString(granted),
				...(sandbox ? { sandbox: true } : {}),
				redirectHost: redirectHost(request.redirectUri),
			},
		});
		return { redirectUri: request.redirectUri, state: request.state };
	},
});

// Approve on the consent page. The code is made here, in an action: mutations
// use a seeded PRNG.
export const approve = action({
	args: {
		requestId: v.id("oauthAuthRequests"),
		organizationId: v.string(),
		scopes: v.array(v.string()),
	},
	returns: v.object({ url: v.string() }),
	handler: async (ctx, args): Promise<{ url: string }> => {
		await requireUserId(ctx);
		const code = randomToken(CODE_PREFIX);
		const {
			redirectUri,
			state,
		}: { redirectUri: string; state: string | undefined } =
			await ctx.runMutation(internal.platform.oauth.grant, {
				...args,
				codeHash: await sha256Hex(code),
			});
		return {
			url: withQuery(redirectUri, { code, state, iss: issuer() }),
		};
	},
});

export const deny = mutation({
	args: { requestId: v.id("oauthAuthRequests") },
	returns: v.object({ url: v.string() }),
	handler: async (ctx, { requestId }) => {
		const userId = await requireUserId(ctx);
		const request = await pendingRequest(ctx, requestId, userId);
		await ctx.db.delete("oauthAuthRequests", requestId);
		return {
			url: withQuery(request.redirectUri, {
				error: "access_denied",
				error_description: "The user did not allow the connection",
				state: request.state,
				iss: issuer(),
			}),
		};
	},
});

// The caller's connected apps across their organizations.
export const listMine = query({
	args: {},
	handler: async (ctx) => {
		const userId = await requireUserId(ctx);
		const grants = (
			await ctx.db
				.query("oauthGrants")
				.withIndex("by_userId", (q) => q.eq("userId", userId))
				.take(MAX_LISTED_ORGANIZATIONS * MAX_GRANTS_PER_USER)
		).filter((row) => row.connectedAt !== undefined);
		const names = await ctx.runQuery(
			components.betterAuth.account.organizations,
			{ organizationIds: [...new Set(grants.map((g) => g.organizationId))] },
		);
		const nameOf = new Map(names.map((org) => [org.id, org.name]));
		const rows = await Promise.all(
			grants.map(async (row) => {
				const key = await ctx.db.get("apiKeys", row.apiKeyId);
				return {
					_id: row._id,
					_creationTime: row._creationTime,
					clientId: row.clientId,
					clientName: row.clientName,
					organizationId: row.organizationId,
					organizationName: nameOf.get(row.organizationId) ?? null,
					scopes: row.scopes,
					connectedAt: row.connectedAt as number,
					lastUsedAt: key?.lastUsedAt ?? null,
				};
			}),
		);
		return rows.sort((a, b) => b._creationTime - a._creationTime);
	},
});

// Owners disconnect their own apps; organization admins may disconnect
// anyone's, as with API keys.
export const revoke = mutation({
	args: { grantId: v.id("oauthGrants") },
	handler: async (ctx, { grantId }) => {
		const userId = await requireUserId(ctx);
		const row = await ctx.db.get("oauthGrants", grantId);
		if (!row) return;
		if (row.userId !== userId) {
			await requireMember(ctx, row.organizationId, "admin");
		} else {
			await requireMember(ctx, row.organizationId);
		}
		await requireRecentStepUp(ctx, row.organizationId);
		await deleteApiKey(ctx, row.apiKeyId);
		await recordAudit(ctx, {
			action: "oauth.revoke",
			organizationId: row.organizationId,
			target: { type: "oauthClient", id: row.clientId, name: row.clientName },
			details: { owner: row.userId },
		});
	},
});

export type TokenError = {
	ok: false;
	error:
		| "invalid_grant"
		| "invalid_client"
		| "invalid_request"
		| "invalid_target"
		| "slow_down";
	description: string;
	retryAfter?: number;
};

type Issued = { ok: true; scope: string; expiresIn: number };
export type TokenResult = Issued | TokenError;

const invalidGrant = (description: string): TokenError => ({
	ok: false,
	error: "invalid_grant",
	description,
});

// Counts a token-endpoint request that presented an unknown code or token,
// with the API keys' failure budgets.
const failed = async (
	ctx: MutationCtx,
	clientIp: string | undefined,
	description: string,
): Promise<TokenError> => {
	const result = await failedKey(ctx, clientIp, description);
	if (!result.ok && result.status === 429) {
		return {
			ok: false,
			error: "slow_down",
			description: result.error,
			retryAfter: result.retryAfter,
		};
	}
	return invalidGrant(description);
};

// A registered confidential client must present its secret; a public one,
// or a metadata document, has none.
const clientAuthenticated = async (
	ctx: MutationCtx,
	clientId: string,
	secretHash: string | undefined,
): Promise<boolean> => {
	if (!clientId.startsWith(CLIENT_ID_PREFIX)) return secretHash === undefined;
	const client = await ctx.db
		.query("oauthClients")
		.withIndex("by_clientId", (q) => q.eq("clientId", clientId))
		.unique();
	if (client?.source !== "registered") return false;
	if (client.secretHash === undefined) return secretHash === undefined;
	return secretHash !== undefined && secretHash === client.secretHash;
};

const invalidClient: TokenError = {
	ok: false,
	error: "invalid_client",
	description: "Client authentication failed",
};

// A code or refresh token turned up twice: assume it leaked and end the
// connection (OAuth 2.1 sections 4.1.3 and 4.3.1).
const revokeForReuse = async (
	ctx: MutationCtx,
	grantRow: Doc<"oauthGrants">,
	what: "code" | "refresh_token",
) => {
	await deleteApiKey(ctx, grantRow.apiKeyId);
	await recordAudit(ctx, {
		action: "oauth.reuse",
		organizationId: grantRow.organizationId,
		outcome: "denied",
		target: {
			type: "oauthClient",
			id: grantRow.clientId,
			name: grantRow.clientName,
		},
		details: { presented: what, owner: grantRow.userId },
		actor: { type: "system" },
	});
};

const issueTokens = async (
	ctx: MutationCtx,
	grantId: Id<"oauthGrants">,
	accessHash: string,
	refreshHash: string,
	now: number,
) => {
	const accessId = await ctx.db.insert("oauthTokens", {
		hash: accessHash,
		grantId,
		kind: "access",
		expiresAt: now + ACCESS_TOKEN_TTL_MS,
	});
	return await ctx.db.insert("oauthTokens", {
		hash: refreshHash,
		grantId,
		kind: "refresh",
		expiresAt: now + REFRESH_TOKEN_TTL_MS,
		accessId,
	});
};

// The refresh token to exchange when an already exchanged one comes back: its
// newest successor, if that is still unused and the first exchange was a
// moment ago. Null means a replay.
const retriedSuccessor = async (
	ctx: MutationCtx,
	token: Doc<"oauthTokens">,
	now: number,
) => {
	if (
		token.rotatedAt === undefined ||
		token.successorId === undefined ||
		now - token.rotatedAt > REFRESH_RETRY_GRACE_MS
	) {
		return null;
	}
	const successor = await ctx.db.get("oauthTokens", token.successorId);
	return successor?.kind === "refresh" &&
		successor.grantId === token.grantId &&
		successor.rotatedAt === undefined &&
		successor.expiresAt > now
		? successor
		: null;
};

export const exchangeCode = internalMutation({
	args: {
		codeHash: v.string(),
		clientId: v.string(),
		clientSecretHash: v.optional(v.string()),
		redirectUri: v.string(),
		challenge: v.string(),
		resource: v.optional(v.string()),
		accessHash: v.string(),
		refreshHash: v.string(),
		clientIp: v.optional(v.string()),
	},
	handler: async (ctx, args): Promise<Issued | TokenError> => {
		const now = Date.now();
		const code = await ctx.db
			.query("oauthCodes")
			.withIndex("by_codeHash", (q) => q.eq("codeHash", args.codeHash))
			.unique();
		if (!code || code.expiresAt <= now) {
			return await failed(ctx, args.clientIp, "Unknown or expired code");
		}
		const grantRow = await ctx.db.get("oauthGrants", code.grantId);
		if (!grantRow) return invalidGrant("Unknown or expired code");
		if (code.clientId !== args.clientId) {
			return invalidGrant("The code was issued to another client");
		}
		if (
			!(await clientAuthenticated(ctx, args.clientId, args.clientSecretHash))
		) {
			return invalidClient;
		}
		if (code.redeemedAt !== undefined) {
			await revokeForReuse(ctx, grantRow, "code");
			return invalidGrant("The code was already used");
		}
		// One try: a code presented with the wrong verifier or redirect is
		// spent, and the connection it would have opened goes with it.
		const mismatch =
			code.redirectUri !== args.redirectUri
				? "redirect_uri does not match the authorization request"
				: code.codeChallenge !== args.challenge
					? "code_verifier does not match the code_challenge"
					: args.resource !== undefined &&
							!sameResource(args.resource, code.resource)
						? "resource does not match the authorization request"
						: null;
		if (mismatch) {
			await deleteApiKey(ctx, grantRow.apiKeyId);
			await recordAudit(ctx, {
				action: "oauth.code_mismatch",
				organizationId: grantRow.organizationId,
				outcome: "denied",
				target: {
					type: "oauthClient",
					id: grantRow.clientId,
					name: grantRow.clientName,
				},
				details: { reason: mismatch, owner: grantRow.userId },
				actor: { type: "system" },
			});
			return invalidGrant(mismatch);
		}
		await ctx.db.patch("oauthCodes", code._id, { redeemedAt: now });
		await ctx.db.patch("oauthGrants", grantRow._id, { connectedAt: now });
		await issueTokens(
			ctx,
			grantRow._id,
			args.accessHash,
			args.refreshHash,
			now,
		);
		return {
			ok: true,
			scope: scopeString(grantRow.scopes),
			expiresIn: ACCESS_TOKEN_TTL_MS / 1000,
		};
	},
});

export const refresh = internalMutation({
	args: {
		refreshHash: v.string(),
		clientId: v.string(),
		clientSecretHash: v.optional(v.string()),
		resource: v.optional(v.string()),
		accessHash: v.string(),
		newRefreshHash: v.string(),
		clientIp: v.optional(v.string()),
	},
	handler: async (ctx, args): Promise<Issued | TokenError> => {
		const now = Date.now();
		const token = await ctx.db
			.query("oauthTokens")
			.withIndex("by_hash", (q) => q.eq("hash", args.refreshHash))
			.unique();
		if (token?.kind !== "refresh" || token.expiresAt <= now) {
			return await failed(
				ctx,
				args.clientIp,
				"Unknown or expired refresh token",
			);
		}
		const grantRow = await ctx.db.get("oauthGrants", token.grantId);
		if (!grantRow) return invalidGrant("Unknown or expired refresh token");
		if (grantRow.clientId !== args.clientId) {
			return invalidGrant("The refresh token was issued to another client");
		}
		if (
			!(await clientAuthenticated(ctx, args.clientId, args.clientSecretHash))
		) {
			return invalidClient;
		}
		let exchanged = token;
		if (token.rotatedAt !== undefined) {
			const successor = await retriedSuccessor(ctx, token, now);
			if (!successor) {
				await revokeForReuse(ctx, grantRow, "refresh_token");
				return invalidGrant("The refresh token was already used");
			}
			exchanged = successor;
		}
		if (
			args.resource !== undefined &&
			!sameResource(args.resource, grantRow.resource)
		) {
			return {
				ok: false,
				error: "invalid_target",
				description: "resource does not match the connection",
			};
		}
		const successorId = await issueTokens(
			ctx,
			grantRow._id,
			args.accessHash,
			args.newRefreshHash,
			now,
		);
		const retried = exchanged !== token;
		// The successor is exchanged too, so one refresh token stays live.
		// After a retry, the one allowed, the old token and the successor it
		// abandons are plain replays from now on: a client whose answer was
		// lost never held that successor.
		await ctx.db.patch("oauthTokens", exchanged._id, {
			rotatedAt: now,
			expiresAt: Math.min(exchanged.expiresAt, now + ROTATED_TOKEN_KEPT_MS),
			successorId: retried ? undefined : successorId,
		});
		if (retried) {
			await ctx.db.patch("oauthTokens", token._id, {
				successorId: undefined,
			});
			// Expired rather than deleted: it still gets the routine 401.
			const lost = exchanged.accessId
				? await ctx.db.get("oauthTokens", exchanged.accessId)
				: null;
			if (lost) {
				await ctx.db.patch("oauthTokens", lost._id, { expiresAt: now });
			}
		}
		return {
			ok: true,
			scope: scopeString(grantRow.scopes),
			expiresIn: ACCESS_TOKEN_TTL_MS / 1000,
		};
	},
});

// RFC 7009. Revoking a refresh token ends the connection; an access token
// only itself. Unknown tokens and other clients' tokens change nothing, and
// the endpoint answers the same either way.
export const revokeToken = internalMutation({
	args: {
		hash: v.string(),
		clientId: v.string(),
		clientSecretHash: v.optional(v.string()),
	},
	handler: async (ctx, args): Promise<{ ok: true } | TokenError> => {
		if (
			!(await clientAuthenticated(ctx, args.clientId, args.clientSecretHash))
		) {
			return invalidClient;
		}
		const token = await ctx.db
			.query("oauthTokens")
			.withIndex("by_hash", (q) => q.eq("hash", args.hash))
			.unique();
		if (!token) return { ok: true };
		const grantRow = await ctx.db.get("oauthGrants", token.grantId);
		if (!grantRow || grantRow.clientId !== args.clientId) return { ok: true };
		if (token.kind === "access") {
			await ctx.db.delete("oauthTokens", token._id);
			return { ok: true };
		}
		await deleteApiKey(ctx, grantRow.apiKeyId);
		await recordAudit(ctx, {
			action: "oauth.revoke",
			organizationId: grantRow.organizationId,
			target: {
				type: "oauthClient",
				id: grantRow.clientId,
				name: grantRow.clientName,
			},
			details: { owner: grantRow.userId, by: "client" },
			actor: { type: "system" },
		});
		return { ok: true };
	},
});

export const register = internalMutation({
	args: {
		clientId: v.string(),
		name: v.string(),
		redirectUris: v.array(v.string()),
		clientUri: v.optional(v.string()),
		secretHash: v.optional(v.string()),
		clientIp: v.string(),
	},
	handler: async (
		ctx,
		{ clientIp, ...client },
	): Promise<{ ok: true } | { ok: false; retryAfter: number }> => {
		const networks = networksOf(clientIp);
		if (!networks) throw new ConvexError("Not an IP address");
		const buckets = [
			...networks.map((key, index) => ({
				name: NETWORK_BUCKETS[index] ?? "registrationsPerProvider",
				key,
			})),
		];
		// Checked before any is spent, so a refusal from a wider limit does
		// not also drain the narrower ones.
		for (const { name, key } of buckets) {
			const { ok, retryAfter } = await oauthLimiter.check(ctx, name, { key });
			if (!ok) {
				return {
					ok: false,
					retryAfter: Math.max(1, Math.ceil(retryAfter / 1000)),
				};
			}
		}
		for (const { name, key } of buckets) {
			await oauthLimiter.limit(ctx, name, { key });
		}
		const overall = await oauthLimiter.limit(ctx, "registrations", {
			key: "all",
		});
		if (!overall.ok) {
			const oldest = await ctx.db
				.query("oauthClients")
				.withIndex("by_source_and_openedAt", (q) =>
					q.eq("source", "registered").eq("openedAt", undefined),
				)
				.first();
			if (oldest) await ctx.db.delete("oauthClients", oldest._id);
		}
		await ctx.db.insert("oauthClients", {
			...client,
			source: "registered",
			expiresAt: Date.now() + REGISTRATION_TTL_MS,
		});
		return { ok: true };
	},
});

export type OAuthAuthResult =
	| (Extract<ApiKeyAuthResult, { ok: true }> & {
			scopes: string[];
			clientName: string;
	  })
	| Extract<ApiKeyAuthResult, { ok: false }>;

const INVALID_TOKEN = "Invalid or expired access token";

// Like apiKeys.authenticate, for an access token: the connection's apiKeys
// row then goes through the same checks, limits and usage record as a key.
export const authenticate = internalMutation({
	args: {
		hash: v.string(),
		resource: v.string(),
		clientIp: v.optional(v.string()),
	},
	handler: async (
		ctx,
		{ hash, resource, clientIp },
	): Promise<OAuthAuthResult> => {
		const now = Date.now();
		const token = await ctx.db
			.query("oauthTokens")
			.withIndex("by_hash", (q) => q.eq("hash", hash))
			.unique();
		if (token?.kind !== "access") {
			const result = await failedKey(ctx, clientIp, INVALID_TOKEN);
			return result.ok
				? { ok: false, status: 401, error: INVALID_TOKEN }
				: result;
		}
		// A token we issued that has run out is routine: the client must see
		// the 401 that makes it refresh, even while junk tokens have spent the
		// failure budget.
		if (token.expiresAt <= now) {
			return { ok: false, status: 401, error: INVALID_TOKEN };
		}
		const grantRow = await ctx.db.get("oauthGrants", token.grantId);
		const key = grantRow
			? await ctx.db.get("apiKeys", grantRow.apiKeyId)
			: null;
		if (
			!grantRow ||
			!key ||
			(key.expiresAt !== undefined && key.expiresAt <= now)
		) {
			return { ok: false, status: 401, error: INVALID_TOKEN };
		}
		if (!sameResource(resource, grantRow.resource)) {
			return {
				ok: false,
				status: 401,
				error: "The access token was issued for another resource",
			};
		}
		const used = await useApiKey(ctx, key, now);
		if (!used.ok) return used;
		return {
			...used,
			scopes: grantRow.scopes,
			clientName: grantRow.clientName,
		};
	},
});

// Expired consent screens, codes, tokens and registrations nobody approved;
// a connection whose code expired unredeemed goes with its code.
export const cleanup = internalMutation({
	args: {},
	handler: async (ctx) => {
		const now = Date.now();
		const requests = await ctx.db
			.query("oauthAuthRequests")
			.withIndex("by_expiresAt", (q) => q.lte("expiresAt", now))
			.take(BATCH);
		for (const row of requests) {
			await ctx.db.delete("oauthAuthRequests", row._id);
		}
		const codes = await ctx.db
			.query("oauthCodes")
			.withIndex("by_expiresAt", (q) => q.lte("expiresAt", now))
			.take(BATCH);
		for (const row of codes) {
			const grantRow = await ctx.db.get("oauthGrants", row.grantId);
			if (grantRow && grantRow.connectedAt === undefined) {
				await deleteApiKey(ctx, grantRow.apiKeyId);
			} else {
				await ctx.db.delete("oauthCodes", row._id);
			}
		}
		const refreshTokens = await ctx.db
			.query("oauthTokens")
			.withIndex("by_kind_and_expiresAt", (q) =>
				q.eq("kind", "refresh").lte("expiresAt", now),
			)
			.take(BATCH);
		const accessTokens = await ctx.db
			.query("oauthTokens")
			.withIndex("by_kind_and_expiresAt", (q) =>
				q
					.eq("kind", "access")
					.lte("expiresAt", now - EXPIRED_ACCESS_TOKEN_KEPT_MS),
			)
			.take(BATCH);
		for (const row of [...refreshTokens, ...accessTokens]) {
			await ctx.db.delete("oauthTokens", row._id);
		}
		const clients = await ctx.db
			.query("oauthClients")
			// Approved registrations have no expiry, which an index sorts first.
			.withIndex("by_expiresAt", (q) =>
				q.gte("expiresAt", 0).lte("expiresAt", now),
			)
			.take(BATCH);
		for (const row of clients) {
			if (row.approvedAt === undefined) {
				await ctx.db.delete("oauthClients", row._id);
			}
		}
		const more = [requests, codes, refreshTokens, accessTokens, clients].some(
			(rows) => rows.length === BATCH,
		);
		if (more) {
			await ctx.scheduler.runAfter(0, internal.platform.oauth.cleanup, {});
		}
	},
});
