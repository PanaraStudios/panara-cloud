import { siteUrl } from "../../authOptions";

// Shared rules of the panel's OAuth authorization server for MCP clients
// (MCP authorization, revision 2025-11-25): token shapes, lifetimes, scopes,
// redirect URIs, PKCE and the URLs it publishes.

export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 2 * 60 * 1000;
export const AUTH_REQUEST_TTL_MS = 10 * 60 * 1000;
// A registration nobody approves is deleted after this; a consent screen
// opened for it late keeps it until that screen has expired.
export const REGISTRATION_TTL_MS = 60 * 60 * 1000;
// An expired access token is remembered this long, so the client still gets
// the 401 that makes it refresh rather than counting as a guessed token.
export const EXPIRED_ACCESS_TOKEN_KEPT_MS = 24 * 60 * 60 * 1000;
// How long an exchanged refresh token is remembered to catch a replay.
export const ROTATED_TOKEN_KEPT_MS = 24 * 60 * 60 * 1000;
// A client whose refresh answer got lost retries with the token it still
// has; within this long of the first exchange that is not taken for a leak.
export const REFRESH_RETRY_GRACE_MS = 2 * 60 * 1000;
export const MIN_DOCUMENT_CACHE_MS = 5 * 60 * 1000;
export const MAX_DOCUMENT_CACHE_MS = 24 * 60 * 60 * 1000;
export const MAX_DOCUMENT_BYTES = 64 * 1024;
export const DOCUMENT_FETCH_TIMEOUT_MS = 5000;
// Connections per user in one organization, apart from the API key limit.
export const MAX_GRANTS_PER_USER = 20;
export const MAX_REDIRECT_URIS = 10;
export const MAX_CLIENT_NAME = 100;
export const MAX_URI_LENGTH = 2000;
export const MAX_STATE_LENGTH = 1000;

// API keys are a prefix of [A-Za-z0-9_-] and base64url, so they never hold a
// dot: a bearer value is an OAuth token or an API key by its shape alone.
export const ACCESS_TOKEN_PREFIX = "pco.at.";
export const REFRESH_TOKEN_PREFIX = "pco.rt.";
export const CODE_PREFIX = "pco.ac.";
export const CLIENT_SECRET_PREFIX = "pco.cs.";
export const CLIENT_ID_PREFIX = "pco.client.";

export const isOAuthToken = (value: string) => value.startsWith("pco.");

export const SCOPE_READ = "mcp:read";
export const SCOPE_WRITE = "mcp:write";
export const SCOPE_SANDBOX = "mcp:sandbox";

export const SCOPES: Record<string, string> = {
	[SCOPE_READ]:
		"See projects, services, servers, deployments and logs, including environment variables and secrets",
	[SCOPE_WRITE]:
		"Deploy, change settings and run any container on the user's servers, as far as their role allows",
	[SCOPE_SANDBOX]: "Run commands and copy files in sandboxes",
};
export const SCOPE_ORDER = [SCOPE_READ, SCOPE_WRITE, SCOPE_SANDBOX];

// What a client gets when its request names no scope we know.
export const DEFAULT_SCOPES = [SCOPE_READ, SCOPE_WRITE];

export const parseScope = (value: string | null | undefined): string[] => {
	const asked = new Set((value ?? "").split(" ").filter(Boolean));
	const known = SCOPE_ORDER.filter((scope) => asked.has(scope));
	return known.length > 0 ? known : DEFAULT_SCOPES;
};

// What the user approved, closed under "write includes read" and "sandbox
// needs write"; unknown names are dropped.
export const normalizeGrantedScopes = (scopes: string[]): string[] => {
	const chosen = new Set(scopes.filter((scope) => scope in SCOPES));
	if (chosen.has(SCOPE_SANDBOX)) chosen.add(SCOPE_WRITE);
	if (chosen.has(SCOPE_WRITE)) chosen.add(SCOPE_READ);
	return SCOPE_ORDER.filter((scope) => chosen.has(scope));
};

// The scope a connection lacks to call a function of this kind, or null.
export const missingScope = (
	scopes: string[],
	kind: "query" | "mutation" | "action",
): string | null => {
	const needed = kind === "query" ? SCOPE_READ : SCOPE_WRITE;
	return scopes.includes(needed) ? null : needed;
};

export const issuer = () => siteUrl().replace(/\/+$/, "");
export const mcpResource = () => `${issuer()}/api/mcp`;
export const resourceMetadataUrl = () =>
	`${issuer()}/.well-known/oauth-protected-resource/api/mcp`;
export const authorizePageUrl = () => `${issuer()}/oauth/authorize`;

// RFC 8707 and the MCP spec: the canonical URI without a trailing slash;
// scheme and host compare case-insensitively.
export const sameResource = (given: string, canonical: string): boolean => {
	let a: URL;
	let b: URL;
	try {
		a = new URL(given);
		b = new URL(canonical);
	} catch {
		return false;
	}
	if (a.hash || a.search || a.username || a.password) return false;
	const path = (url: URL) => url.pathname.replace(/\/+$/, "");
	return a.origin === b.origin && path(a) === path(b);
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// RFC 8252: https anywhere; http only back to the user's own machine (any
// port); private-use schemes named after a domain (com.example.app:/cb).
export const validRedirectUri = (value: string): boolean => {
	if (value.length > MAX_URI_LENGTH) return false;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.hash || value.includes("#")) return false;
	if (url.username || url.password) return false;
	if (url.protocol === "https:") return url.hostname !== "";
	if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
	return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol);
};

export const isLoopbackRedirect = (value: string): boolean => {
	try {
		const url = new URL(value);
		return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
	} catch {
		return false;
	}
};

export const redirectHost = (value: string): string => {
	try {
		const url = new URL(value);
		return url.host || `${url.protocol}${url.pathname.split("/")[0]}`;
	} catch {
		return value;
	}
};

// A client ID metadata document's URL: https with a path, nothing that
// could make two spellings name the same document.
export const isMetadataDocumentUrl = (value: string): boolean => {
	if (!value.startsWith("https://") || value.length > MAX_URI_LENGTH) {
		return false;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.href !== value) return false;
	if (url.hash || url.username || url.password) return false;
	if (url.pathname === "/" || url.pathname === "") return false;
	return !url.pathname.split("/").some((part) => part === "." || part === "..");
};

const base64url = (bytes: Uint8Array): string => {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
};

// Actions and HTTP actions only: mutations use a seeded PRNG.
export const randomToken = (prefix: string): string =>
	`${prefix}${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;

export const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
export const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export const pkceChallenge = async (verifier: string): Promise<string> =>
	base64url(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
		),
	);

export const scopeString = (scopes: string[]) => scopes.join(" ");

export const protectedResourceMetadata = () => ({
	resource: mcpResource(),
	authorization_servers: [issuer()],
	scopes_supported: SCOPE_ORDER,
	bearer_methods_supported: ["header"],
	resource_name: "Panara Cloud",
	resource_documentation: `${issuer()}/settings/api-keys`,
});

export const authorizationServerMetadata = () => {
	const base = issuer();
	return {
		issuer: base,
		authorization_endpoint: authorizePageUrl(),
		token_endpoint: `${base}/api/oauth/token`,
		registration_endpoint: `${base}/api/oauth/register`,
		revocation_endpoint: `${base}/api/oauth/revoke`,
		response_types_supported: ["code"],
		response_modes_supported: ["query"],
		grant_types_supported: ["authorization_code", "refresh_token"],
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: [
			"none",
			"client_secret_post",
			"client_secret_basic",
		],
		revocation_endpoint_auth_methods_supported: [
			"none",
			"client_secret_post",
			"client_secret_basic",
		],
		scopes_supported: SCOPE_ORDER,
		client_id_metadata_document_supported: true,
		authorization_response_iss_parameter_supported: true,
		service_documentation: `${base}/settings/api-keys`,
	};
};

// The 401 challenge of /api/mcp for a client without a usable token.
export const bearerChallenge = (error?: "invalid_token") =>
	[
		"Bearer",
		[
			`resource_metadata="${resourceMetadataUrl()}"`,
			`scope="${scopeString(DEFAULT_SCOPES)}"`,
			...(error ? [`error="${error}"`] : []),
		].join(", "),
	].join(" ");

export const withQuery = (
	uri: string,
	params: Record<string, string | undefined>,
): string => {
	const url = new URL(uri);
	for (const [name, value] of Object.entries(params)) {
		if (value !== undefined) url.searchParams.set(name, value);
	}
	return url.toString();
};

const ipv4Bytes = (text: string): number[] | null => {
	const parts = text.split(".");
	if (parts.length !== 4) return null;
	const bytes = parts.map((part) =>
		/^(?:0|[1-9]\d{0,2})$/.test(part) ? Number(part) : 256,
	);
	return bytes.every((byte) => byte <= 255) ? bytes : null;
};

const ipv6Groups = (half: string, last: boolean): number[] | null => {
	if (!half) return [];
	const parts = half.split(":");
	const groups: number[] = [];
	for (const [index, part] of parts.entries()) {
		if (last && index === parts.length - 1 && part.includes(".")) {
			const v4 = ipv4Bytes(part);
			if (!v4) return null;
			groups.push(
				((v4[0] ?? 0) << 8) | (v4[1] ?? 0),
				((v4[2] ?? 0) << 8) | (v4[3] ?? 0),
			);
		} else if (/^[0-9a-f]{1,4}$/.test(part)) {
			groups.push(Number.parseInt(part, 16));
		} else {
			return null;
		}
	}
	return groups;
};

// An address as the panel's proxy writes it: IPv4 as four bytes (an
// IPv4-mapped IPv6 address too), IPv6 as eight groups. Anything else, a port,
// brackets or a zone included, is null.
export const parseIp = (
	ip: string,
): { v4: number[] } | { v6: number[] } | null => {
	if (!ip.includes(":")) {
		const v4 = ipv4Bytes(ip);
		return v4 ? { v4 } : null;
	}
	const halves = ip.toLowerCase().split("::");
	if (halves.length > 2) return null;
	const [head = "", tail] = halves;
	const left = ipv6Groups(head, tail === undefined);
	const right = tail === undefined ? [] : ipv6Groups(tail, true);
	if (!left || !right) return null;
	const missing = 8 - left.length - right.length;
	if (tail === undefined ? missing !== 0 : missing < 1) return null;
	const groups = [...left, ...Array<number>(missing).fill(0), ...right];
	if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
		const [high = 0, low = 0] = groups.slice(6);
		return { v4: [high >> 8, high & 0xff, low >> 8, low & 0xff] };
	}
	return { v6: groups };
};

// Registrations are limited per network, narrowest first: one host commonly
// holds a whole IPv6 /64 and an IPv4 /24 is the usual smallest block a
// client controls, but an IPv6 /48 (free from tunnel brokers) is 65,536 /64s,
// so the wider blocks around them have limits of their own.
export const networksOf = (ip: string): string[] | null => {
	const parsed = parseIp(ip);
	if (!parsed) return null;
	if ("v4" in parsed) {
		const [a, b, c] = parsed.v4;
		return [`${a}.${b}.${c}.0/24`, `${a}.${b}.0.0/16`];
	}
	const hex = parsed.v6.map((group) => group.toString(16));
	return [64, 48, 32].map(
		(bits) => `${hex.slice(0, bits / 16).join(":")}::/${bits}`,
	);
};
