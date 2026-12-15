import { providerFetch } from "./fetch";
import {
	DOCUMENT_FETCH_TIMEOUT_MS,
	MAX_CLIENT_NAME,
	MAX_DOCUMENT_BYTES,
	MAX_DOCUMENT_CACHE_MS,
	MAX_REDIRECT_URIS,
	MAX_URI_LENGTH,
	MIN_DOCUMENT_CACHE_MS,
	validRedirectUri,
} from "./oauth";

export type Client = {
	clientId: string;
	source: "registered" | "document";
	name: string;
	redirectUris: string[];
	clientUri?: string;
};

export const DOCUMENT_UNUSABLE =
	"The app's metadata document could not be used";

// Why a document was refused, for the log. The page only ever hears that it
// could not be used.
export type DocumentProblem =
	| "unreachable"
	| "http_status"
	| "too_large"
	| "not_json_object"
	| "client_id_mismatch"
	| "no_redirect_uris"
	| "client_authentication";

const clipName = (value: unknown): string =>
	typeof value === "string" && value.trim()
		? value.trim().slice(0, MAX_CLIENT_NAME)
		: "Unnamed client";

const readCapped = async (response: Response): Promise<string | null> => {
	const declared = Number(response.headers.get("content-length") ?? 0);
	if (declared > MAX_DOCUMENT_BYTES) return null;
	const reader = response.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_DOCUMENT_BYTES) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
};

const cacheMs = (cacheControl: string | null): number => {
	const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl ?? "");
	const ms = maxAge ? Number(maxAge[1]) * 1000 : 0;
	return Math.min(MAX_DOCUMENT_CACHE_MS, Math.max(MIN_DOCUMENT_CACHE_MS, ms));
};

// A client ID metadata document (MCP authorization, 2025-11-25): fetched
// through the panel's outbound guard (no private, loopback or metadata
// addresses, no redirects, and no fetch at all when where the name points
// cannot be checked), small, and naming itself.
export const fetchClientDocument = async (
	url: string,
): Promise<
	{ client: Client; expiresAt: number } | { problem: DocumentProblem }
> => {
	let response: Response;
	try {
		response = await providerFetch(
			url,
			{ headers: { accept: "application/json" } },
			DOCUMENT_FETCH_TIMEOUT_MS,
			// Stops a pinned fetch at the cap, before it buffers the answer.
			{ failClosed: true, maxBytes: MAX_DOCUMENT_BYTES },
		);
	} catch (error) {
		return {
			problem: /larger than/.test(String(error)) ? "too_large" : "unreachable",
		};
	}
	if (!response.ok) return { problem: "http_status" };
	const text = await readCapped(response);
	if (text === null) return { problem: "too_large" };
	let document: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(text);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { problem: "not_json_object" };
		}
		document = parsed as Record<string, unknown>;
	} catch {
		return { problem: "not_json_object" };
	}
	if (document.client_id !== url) return { problem: "client_id_mismatch" };
	const redirectUris = document.redirect_uris;
	if (
		!Array.isArray(redirectUris) ||
		redirectUris.length === 0 ||
		redirectUris.length > MAX_REDIRECT_URIS ||
		!redirectUris.every(
			(uri): uri is string => typeof uri === "string" && validRedirectUri(uri),
		)
	) {
		return { problem: "no_redirect_uris" };
	}
	const method = document.token_endpoint_auth_method;
	if (method !== undefined && method !== "none") {
		return { problem: "client_authentication" };
	}
	const clientUri =
		typeof document.client_uri === "string" &&
		document.client_uri.length <= MAX_URI_LENGTH &&
		document.client_uri.startsWith("https://")
			? document.client_uri
			: undefined;
	return {
		client: {
			clientId: url,
			source: "document",
			name: clipName(document.client_name),
			redirectUris,
			...(clientUri ? { clientUri } : {}),
		},
		expiresAt: Date.now() + cacheMs(response.headers.get("cache-control")),
	};
};
