import type { HttpRouter } from "convex/server";
import catalogJson from "../../api/catalog.json";
import { internal } from "../_generated/api";
import { type ActionCtx, httpAction } from "../_generated/server";
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from "../authLimits";
import { jsonError, requireApiKey, whoAmI } from "./lib/apiAuth";
import { CALL_PREFIX, handleApiCall } from "./lib/apiGateway";
import {
	type Catalog,
	DEFAULT_OAUTH_TOOLS,
	mcpTools,
	SEARCH_TOOL,
	searchTools,
	toMcpTool,
	toolName,
} from "./lib/apiSpec";
import { type ApiResult, handleMcp, type McpBackend } from "./lib/mcp";
import { bearerChallenge, missingScope } from "./lib/oauth";
import {
	authorizationServerDocument,
	handleRegister,
	handleRevoke,
	handleToken,
	preflight,
	protectedResourceDocument,
} from "./lib/oauthHttp";

const API_PREFIX = "/api/v1";

// Answers carry data of one key's user. Behind a CDN that caches by URL (a
// "cache everything" rule on the panel's domain, which also serves
// /convex-site), a cacheable GET would hand them to the next caller.
const apiRoute = (
	handler: (ctx: ActionCtx, req: Request) => Promise<Response>,
) =>
	httpAction(async (ctx, req) => {
		const response = await handler(ctx, req);
		response.headers.set("Cache-Control", "no-store");
		return response;
	});
const DEFAULT_PAGE_SIZE = 100;

const catalog = catalogJson as Catalog;
const functionByTool = new Map(
	catalog.functions.map((fn) => [toolName(fn.name), fn.name]),
);

const kindOf = new Map(
	catalog.functions.map((fn) => [toolName(fn.name), fn.kind]),
);
const allowedFor = (scopes: string[]) => (tool: { name: string }) => {
	const kind = kindOf.get(tool.name);
	return kind !== undefined && missingScope(scopes, kind) === null;
};
const defaultOAuthTools = catalog.functions
	.filter((fn) => DEFAULT_OAUTH_TOOLS.includes(fn.name))
	.map((fn) => toMcpTool(fn));

const toResult = async (response: Response): Promise<ApiResult> => ({
	status: response.status,
	body: await response.json().catch(() => null),
	retryAfter: response.headers.get("retry-after"),
});

// MCP tool calls go through the same handlers as the REST routes, with the
// MCP request's API key or OAuth access token and the client address the web
// server vouched for. Only here are OAuth tokens accepted.
const gatewayBackend = (ctx: ActionCtx, req: Request): McpBackend => {
	const origin = new URL(req.url).origin;
	const headers = (apiKey: string) => {
		const out: Record<string, string> = { "x-api-key": apiKey };
		for (const name of [PROXY_SECRET_HEADER, CLIENT_IP_HEADER]) {
			const value = req.headers.get(name);
			if (value) out[name] = value;
		}
		return out;
	};
	return {
		whoAmI: async (apiKey) =>
			toResult(
				await whoAmI(
					ctx,
					new Request(`${origin}${API_PREFIX}/me`, {
						headers: headers(apiKey),
					}),
					{ acceptOAuth: true },
				),
			),
		call: async (apiKey, name, args) =>
			toResult(
				await handleApiCall(
					ctx,
					new Request(`${origin}${CALL_PREFIX}${encodeURIComponent(name)}`, {
						method: "POST",
						headers: {
							...headers(apiKey),
							"content-type": "application/json",
						},
						body: JSON.stringify(args),
					}),
					{ acceptOAuth: true },
				),
			),
		tools: (groups, access) => {
			if (!access) return mcpTools(catalog, groups);
			const listed =
				groups.length === 0
					? [SEARCH_TOOL, ...defaultOAuthTools]
					: mcpTools(catalog, groups);
			return listed.filter(
				(tool) => tool === SEARCH_TOOL || allowedFor(access.scopes)(tool),
			);
		},
		functionForTool: (tool) => functionByTool.get(tool),
		challenge: bearerChallenge,
		search: (query, limit, access) =>
			searchTools(
				mcpTools(catalog).filter(allowedFor(access.scopes)),
				query,
				limit,
			),
	};
};

export const registerPlatformRoutes = (http: HttpRouter) => {
	for (const method of ["GET", "POST"] as const) {
		http.route({
			pathPrefix: CALL_PREFIX,
			method,
			handler: apiRoute((ctx, req) => handleApiCall(ctx, req)),
		});
	}

	http.route({
		path: `${API_PREFIX}/me`,
		method: "GET",
		handler: apiRoute((ctx, req) => whoAmI(ctx, req)),
	});

	// The web server proxies the panel's /api/mcp here, as it does
	// /api/v1/*; the MCP server used to run in the web app's Node server.
	for (const method of ["POST", "GET", "DELETE"] as const) {
		http.route({
			path: "/api/mcp",
			method,
			handler: httpAction((ctx, req) =>
				handleMcp(req, gatewayBackend(ctx, req)),
			),
		});
	}

	// The panel's OAuth authorization server for MCP clients. The web server
	// proxies these paths from the panel's own origin, which is the issuer.
	const documents = [
		["/.well-known/oauth-protected-resource", protectedResourceDocument],
		[
			"/.well-known/oauth-protected-resource/api/mcp",
			protectedResourceDocument,
		],
		["/.well-known/oauth-authorization-server", authorizationServerDocument],
	] as const;
	for (const [path, document] of documents) {
		http.route({
			path,
			method: "GET",
			handler: httpAction(async () => document()),
		});
		http.route({
			path,
			method: "OPTIONS",
			handler: httpAction(async () => preflight()),
		});
	}
	const endpoints = [
		["/api/oauth/token", handleToken],
		["/api/oauth/register", handleRegister],
		["/api/oauth/revoke", handleRevoke],
	] as const;
	for (const [path, handler] of endpoints) {
		http.route({
			path,
			method: "POST",
			handler: httpAction((ctx, req) => handler(ctx, req)),
		});
		http.route({
			path,
			method: "OPTIONS",
			handler: httpAction(async () => preflight()),
		});
	}

	http.route({
		path: `${API_PREFIX}/projects`,
		method: "GET",
		handler: apiRoute(async (ctx, req) => {
			try {
				const { organizationId, userId } = await requireApiKey(ctx, req);
				const limit = Number(
					new URL(req.url).searchParams.get("limit") ?? DEFAULT_PAGE_SIZE,
				);
				const projects = await ctx.runQuery(
					internal.platform.publicApi.listProjects,
					{
						organizationId,
						userId,
						limit: Number.isFinite(limit) ? limit : DEFAULT_PAGE_SIZE,
					},
				);
				return Response.json({ data: projects });
			} catch (error) {
				return jsonError(error);
			}
		}),
	});

	http.route({
		pathPrefix: `${API_PREFIX}/projects/`,
		method: "GET",
		handler: apiRoute(async (ctx, req) => {
			try {
				const { organizationId, userId } = await requireApiKey(ctx, req);
				const projectId = decodeURIComponent(
					new URL(req.url).pathname.slice(`${API_PREFIX}/projects/`.length),
				);
				const project = projectId.includes("/")
					? null
					: await ctx.runQuery(internal.platform.publicApi.getProject, {
							organizationId,
							userId,
							projectId,
						});
				if (!project) {
					return Response.json({ error: "Not found" }, { status: 404 });
				}
				return Response.json({ data: project });
			} catch (error) {
				return jsonError(error);
			}
		}),
	});
};
