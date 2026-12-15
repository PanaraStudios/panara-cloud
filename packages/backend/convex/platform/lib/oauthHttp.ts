import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { trustedClientIp } from "../../authLimits";
import { sha256Hex } from "../../lib/crypto";
import type { TokenError, TokenResult } from "../oauth";
import {
	ACCESS_TOKEN_PREFIX,
	authorizationServerMetadata,
	CLIENT_ID_PREFIX,
	CLIENT_SECRET_PREFIX,
	CODE_VERIFIER,
	MAX_CLIENT_NAME,
	MAX_REDIRECT_URIS,
	MAX_URI_LENGTH,
	networksOf,
	pkceChallenge,
	protectedResourceMetadata,
	REFRESH_TOKEN_PREFIX,
	randomToken,
	validRedirectUri,
} from "./oauth";

// The HTTP side of the panel's OAuth authorization server: discovery
// documents (RFC 9728, RFC 8414), dynamic client registration (RFC 7591), the
// token endpoint and revocation (RFC 7009). The authorization endpoint is a
// panel page (/oauth/authorize) backed by platform/oauth.ts.
//
// These endpoints read no cookie and act only on what the request body
// proves (a code with its PKCE verifier, a refresh token, a client secret),
// so any web origin may call them.

const MAX_BODY_BYTES = 16 * 1024;

const CORS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers":
		"authorization, content-type, mcp-protocol-version",
	"Access-Control-Max-Age": "86400",
};

const json = (
	body: unknown,
	status = 200,
	headers: Record<string, string> = {},
) =>
	Response.json(body, {
		status,
		headers: {
			...CORS,
			"Cache-Control": "no-store",
			Pragma: "no-cache",
			...headers,
		},
	});

const oauthError = (
	status: number,
	error: string,
	description: string,
	headers: Record<string, string> = {},
) => json({ error, error_description: description }, status, headers);

export const preflight = () =>
	new Response(null, { status: 204, headers: CORS });

const metadata = (body: unknown) =>
	Response.json(body, {
		headers: { ...CORS, "Cache-Control": "public, max-age=300" },
	});

export const protectedResourceDocument = () =>
	metadata(protectedResourceMetadata());

export const authorizationServerDocument = () =>
	metadata(authorizationServerMetadata());

const readBody = async (req: Request): Promise<string | null> => {
	if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
		return null;
	}
	const raw = await req.arrayBuffer();
	return raw.byteLength > MAX_BODY_BYTES ? null : new TextDecoder().decode(raw);
};

type Form = { get: (name: string) => string | undefined; all: URLSearchParams };

// RFC 6749 3.1/3.2: form-encoded, and no parameter sent twice.
const readForm = async (req: Request): Promise<Form | Response> => {
	if (
		!(req.headers.get("content-type") ?? "")
			.toLowerCase()
			.startsWith("application/x-www-form-urlencoded")
	) {
		return oauthError(
			400,
			"invalid_request",
			"Send the parameters as application/x-www-form-urlencoded",
		);
	}
	const text = await readBody(req);
	if (text === null) {
		return oauthError(400, "invalid_request", "Request larger than 16 KB");
	}
	const params = new URLSearchParams(text);
	const seen = new Set<string>();
	for (const name of params.keys()) {
		if (seen.has(name)) {
			return oauthError(
				400,
				name === "resource" ? "invalid_target" : "invalid_request",
				`${name} is sent more than once`,
			);
		}
		seen.add(name);
	}
	return {
		get: (name) => params.get(name) ?? undefined,
		all: params,
	};
};

type Credentials = { clientId: string; secret?: string; basic: boolean };

const decodeComponent = (value: string): string | null => {
	try {
		return decodeURIComponent(value.replaceAll("+", " "));
	} catch {
		return null;
	}
};

// client_secret_basic (RFC 6749 2.3.1, each part form-encoded) or
// client_secret_post; a public client sends only client_id.
const readCredentials = (req: Request, form: Form): Credentials | Response => {
	const header = req.headers.get("authorization");
	const basic = header ? /^Basic\s+(.+)$/i.exec(header) : null;
	if (basic) {
		if (form.get("client_secret") !== undefined) {
			return oauthError(
				400,
				"invalid_request",
				"Send the client secret one way, not two",
			);
		}
		let decoded: string;
		try {
			decoded = atob(basic[1].trim());
		} catch {
			return oauthError(401, "invalid_client", "Malformed Basic credentials", {
				"WWW-Authenticate": "Basic",
			});
		}
		const split = decoded.indexOf(":");
		const clientId = decodeComponent(decoded.slice(0, Math.max(0, split)));
		const secret = decodeComponent(decoded.slice(split + 1));
		if (split < 0 || !clientId || secret === null) {
			return oauthError(401, "invalid_client", "Malformed Basic credentials", {
				"WWW-Authenticate": "Basic",
			});
		}
		const bodyId = form.get("client_id");
		if (bodyId !== undefined && bodyId !== clientId) {
			return oauthError(400, "invalid_request", "client_id does not match");
		}
		return { clientId, secret, basic: true };
	}
	const clientId = form.get("client_id");
	if (!clientId) {
		return oauthError(401, "invalid_client", "client_id is missing");
	}
	return { clientId, secret: form.get("client_secret"), basic: false };
};

const tokenErrorResponse = (result: TokenError, basic: boolean) => {
	if (result.error === "invalid_client") {
		return oauthError(
			401,
			"invalid_client",
			result.description,
			basic ? { "WWW-Authenticate": "Basic" } : {},
		);
	}
	if (result.error === "slow_down") {
		return oauthError(
			429,
			"invalid_request",
			result.description,
			result.retryAfter ? { "Retry-After": String(result.retryAfter) } : {},
		);
	}
	return oauthError(400, result.error, result.description);
};

export const handleToken = async (
	ctx: Pick<ActionCtx, "runMutation">,
	req: Request,
): Promise<Response> => {
	const form = await readForm(req);
	if (form instanceof Response) return form;
	const credentials = readCredentials(req, form);
	if (credentials instanceof Response) return credentials;
	const clientSecretHash =
		credentials.secret !== undefined
			? await sha256Hex(credentials.secret)
			: undefined;
	const clientIp = trustedClientIp(req.headers) ?? undefined;
	const resource = form.get("resource");
	const accessToken = randomToken(ACCESS_TOKEN_PREFIX);
	const refreshToken = randomToken(REFRESH_TOKEN_PREFIX);
	const grantType = form.get("grant_type");
	let result: TokenResult;
	if (grantType === "authorization_code") {
		const code = form.get("code");
		const redirectUri = form.get("redirect_uri");
		const verifier = form.get("code_verifier") ?? "";
		if (!code || !redirectUri) {
			return oauthError(
				400,
				"invalid_request",
				"code and redirect_uri are required",
			);
		}
		if (!CODE_VERIFIER.test(verifier)) {
			return oauthError(
				400,
				"invalid_request",
				"code_verifier is missing or malformed (PKCE is required)",
			);
		}
		result = await ctx.runMutation(internal.platform.oauth.exchangeCode, {
			codeHash: await sha256Hex(code),
			clientId: credentials.clientId,
			clientSecretHash,
			redirectUri,
			challenge: await pkceChallenge(verifier),
			resource,
			accessHash: await sha256Hex(accessToken),
			refreshHash: await sha256Hex(refreshToken),
			clientIp,
		});
	} else if (grantType === "refresh_token") {
		const presented = form.get("refresh_token");
		if (!presented) {
			return oauthError(400, "invalid_request", "refresh_token is required");
		}
		result = await ctx.runMutation(internal.platform.oauth.refresh, {
			refreshHash: await sha256Hex(presented),
			clientId: credentials.clientId,
			clientSecretHash,
			resource,
			accessHash: await sha256Hex(accessToken),
			newRefreshHash: await sha256Hex(refreshToken),
			clientIp,
		});
	} else {
		return oauthError(
			400,
			"unsupported_grant_type",
			"grant_type must be authorization_code or refresh_token",
		);
	}
	if (!result.ok) return tokenErrorResponse(result, credentials.basic);
	return json({
		access_token: accessToken,
		token_type: "Bearer",
		expires_in: result.expiresIn,
		refresh_token: refreshToken,
		scope: result.scope,
	});
};

export const handleRevoke = async (
	ctx: Pick<ActionCtx, "runMutation">,
	req: Request,
): Promise<Response> => {
	const form = await readForm(req);
	if (form instanceof Response) return form;
	const credentials = readCredentials(req, form);
	if (credentials instanceof Response) return credentials;
	const token = form.get("token");
	if (!token) return oauthError(400, "invalid_request", "token is required");
	const result = await ctx.runMutation(internal.platform.oauth.revokeToken, {
		hash: await sha256Hex(token),
		clientId: credentials.clientId,
		clientSecretHash:
			credentials.secret !== undefined
				? await sha256Hex(credentials.secret)
				: undefined,
	});
	if (!result.ok) return tokenErrorResponse(result, credentials.basic);
	return new Response(null, {
		status: 200,
		headers: { ...CORS, "Cache-Control": "no-store" },
	});
};

const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"];
const GRANT_TYPES = ["authorization_code", "refresh_token"];

const stringList = (value: unknown): string[] | null =>
	Array.isArray(value) && value.every((item) => typeof item === "string")
		? value
		: null;

const badMetadata = (description: string) =>
	oauthError(400, "invalid_client_metadata", description);

export const handleRegister = async (
	ctx: Pick<ActionCtx, "runMutation">,
	req: Request,
): Promise<Response> => {
	// Without the panel proxy's proof there is no address to limit by, and
	// a shared bucket would let one caller block everyone's registrations.
	const clientIp = trustedClientIp(req.headers);
	if (!clientIp || !networksOf(clientIp)) {
		return oauthError(
			403,
			"invalid_request",
			"Register through the panel's address",
		);
	}
	if (
		!(req.headers.get("content-type") ?? "")
			.toLowerCase()
			.startsWith("application/json")
	) {
		return badMetadata("Send the client metadata as application/json");
	}
	const text = await readBody(req);
	if (text === null) return badMetadata("Request larger than 16 KB");
	let body: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(text);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("not an object");
		}
		body = parsed as Record<string, unknown>;
	} catch {
		return badMetadata("The client metadata is not a JSON object");
	}
	const redirectUris = stringList(body.redirect_uris);
	if (
		!redirectUris ||
		redirectUris.length === 0 ||
		redirectUris.length > MAX_REDIRECT_URIS
	) {
		return oauthError(
			400,
			"invalid_redirect_uri",
			`redirect_uris must list 1 to ${MAX_REDIRECT_URIS} addresses`,
		);
	}
	const invalid = redirectUris.find((uri) => !validRedirectUri(uri));
	if (invalid !== undefined) {
		return oauthError(
			400,
			"invalid_redirect_uri",
			`${invalid.slice(0, 200)} is not allowed: use https, http on localhost, or a private-use scheme (com.example.app:/callback), without a fragment`,
		);
	}
	// RFC 7591 2: the default is client_secret_basic.
	const method =
		body.token_endpoint_auth_method === undefined
			? "client_secret_basic"
			: body.token_endpoint_auth_method;
	if (typeof method !== "string" || !AUTH_METHODS.includes(method)) {
		return badMetadata(
			`token_endpoint_auth_method must be one of ${AUTH_METHODS.join(", ")}`,
		);
	}
	const grantTypes =
		body.grant_types === undefined
			? ["authorization_code"]
			: stringList(body.grant_types);
	if (!grantTypes || grantTypes.some((type) => !GRANT_TYPES.includes(type))) {
		return badMetadata(`grant_types may list ${GRANT_TYPES.join(" and ")}`);
	}
	const responseTypes =
		body.response_types === undefined
			? ["code"]
			: stringList(body.response_types);
	if (!responseTypes || responseTypes.some((type) => type !== "code")) {
		return badMetadata("response_types may only list code");
	}
	const name =
		typeof body.client_name === "string" && body.client_name.trim()
			? body.client_name.trim().slice(0, MAX_CLIENT_NAME)
			: "Unnamed client";
	const clientUri =
		typeof body.client_uri === "string" &&
		body.client_uri.startsWith("https://") &&
		body.client_uri.length <= MAX_URI_LENGTH
			? body.client_uri
			: undefined;
	const clientId = randomToken(CLIENT_ID_PREFIX);
	const secret =
		method === "none" ? undefined : randomToken(CLIENT_SECRET_PREFIX);
	const result = await ctx.runMutation(internal.platform.oauth.register, {
		clientId,
		name,
		redirectUris,
		clientUri,
		secretHash: secret ? await sha256Hex(secret) : undefined,
		clientIp,
	});
	if (!result.ok) {
		return oauthError(
			429,
			"invalid_request",
			"Too many client registrations; try again later",
			{ "Retry-After": String(result.retryAfter) },
		);
	}
	return json(
		{
			client_id: clientId,
			client_id_issued_at: Math.floor(Date.now() / 1000),
			client_name: name,
			redirect_uris: redirectUris,
			grant_types: GRANT_TYPES,
			response_types: ["code"],
			token_endpoint_auth_method: method,
			...(clientUri ? { client_uri: clientUri } : {}),
			...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
		},
		201,
	);
};
