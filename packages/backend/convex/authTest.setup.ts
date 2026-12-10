import rateLimiter from "@convex-dev/rate-limiter/test";
import { hashPassword } from "better-auth/crypto";
import { expect } from "vitest";
import { components, internal } from "./_generated/api";
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from "./authLimits";
import { SITE_URL, setup, type TestConvex } from "./test.setup";

// Better Auth over HTTP, as the web app's /api/auth proxy calls it.

export const AUTH_SITE = "http://localhost:3000";
export const PASSWORD = "correct horse battery";
export const PROXY_SECRET = "proxy-secret-for-tests";

export const authEnv = () => {
	process.env.SITE_URL = AUTH_SITE;
	process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-123";
	process.env.PANARA_CLOUD_PROXY_SECRET = PROXY_SECRET;
	delete process.env.LOG_AUTH_LINKS;
	delete process.env.RESEND_API_KEY;
};

export const viaProxy = (ip: string) => ({
	[PROXY_SECRET_HEADER]: PROXY_SECRET,
	[CLIENT_IP_HEADER]: ip,
});

export const authFetch = (
	t: TestConvex,
	path: string,
	init: {
		method?: string;
		body?: object;
		cookie?: string;
		headers?: Record<string, string>;
	} = {},
) =>
	t.fetch(`/api/auth${path}`, {
		method: init.method ?? (init.body ? "POST" : "GET"),
		headers: {
			...(init.body ? { "Content-Type": "application/json" } : {}),
			Origin: AUTH_SITE,
			...(init.cookie ? { Cookie: init.cookie } : {}),
			...init.headers,
		},
		body: init.body ? JSON.stringify(init.body) : undefined,
	});

export const cookiesOf = (response: Response) =>
	(response.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]);

// Applies Set-Cookie headers to a Cookie header value, like a browser.
export const withCookies = (cookie: string, response: Response) => {
	const jar = new Map(
		cookie
			.split(/;\s*/)
			.filter(Boolean)
			.map((pair) => [pair.split("=")[0], pair] as const),
	);
	for (const pair of cookiesOf(response)) {
		const [name, value] = [
			pair.split("=")[0],
			pair.slice(pair.indexOf("=") + 1),
		];
		if (value) jar.set(name, pair);
		else jar.delete(name);
	}
	return [...jar.values()].join("; ");
};

export const userByEmail = async (t: TestConvex, email: string) => {
	const user = (await t.run((ctx) =>
		ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: "user",
			where: [{ field: "email", value: email }],
		}),
	)) as { _id: string } | null;
	if (!user) throw new Error(`no user ${email}`);
	return user._id;
};

// The instance administrator, signed up through the installer's link.
export const authSetup = async (email = "admin@example.test") => {
	authEnv();
	const t = setup();
	rateLimiter.register(t);
	const { url } = await t.action(internal.install.setupLink, {});
	const response = await authFetch(t, "/sign-up/email", {
		body: {
			name: "Admin",
			email,
			password: PASSWORD,
			setupToken: new URL(url).searchParams.get("setup"),
		},
	});
	expect(response.status).toBe(200);
	return { t, adminId: await userByEmail(t, email) };
};

// A further verified account with a password, as an invited sign-up leaves.
export const addAccount = async (
	t: TestConvex,
	email: string,
	name: string,
) => {
	const user = (await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "user",
			data: {
				name,
				email,
				emailVerified: true,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
		},
	} as never)) as { _id: string };
	const hash = await hashPassword(PASSWORD);
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "account",
			data: {
				userId: user._id,
				accountId: user._id,
				providerId: "credential",
				password: hash,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
		},
	} as never);
	return user._id;
};

export type Session = { cookie: string; sessionId: string; userId: string };

export const signIn = async (
	t: TestConvex,
	email: string,
	headers: Record<string, string> = {},
): Promise<Session> => {
	const response = await authFetch(t, "/sign-in/email", {
		body: { email, password: PASSWORD },
		headers,
	});
	expect(response.status).toBe(200);
	const cookie = withCookies("", response);
	const current = await authFetch(t, "/get-session", { cookie });
	const body = (await current.json()) as {
		session: { id: string; userId: string };
	};
	return { cookie, sessionId: body.session.id, userId: body.session.userId };
};

// The Convex identity the web app's JWT carries for this session.
export const asSession = (t: TestConvex, session: Session) =>
	t.withIdentity({
		subject: session.userId,
		issuer: SITE_URL,
		sessionId: session.sessionId,
	});

export const stepUpWithPassword = (
	t: TestConvex,
	session: Session,
	organizationId?: string,
	password = PASSWORD,
	headers: Record<string, string> = {},
) =>
	authFetch(t, "/step-up/password", {
		body: { password, ...(organizationId ? { organizationId } : {}) },
		cookie: session.cookie,
		headers,
	});

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const base32Decode = (input: string) => {
	const clean = input.replace(/=+$/, "").toUpperCase();
	const bytes: number[] = [];
	let bits = 0;
	let value = 0;
	for (const char of clean) {
		value = (value << 5) | BASE32.indexOf(char);
		bits += 5;
		if (bits >= 8) {
			bytes.push((value >>> (bits - 8)) & 0xff);
			bits -= 8;
		}
	}
	return new Uint8Array(bytes);
};

// RFC 6238 with SHA-1, 6 digits and 30 seconds, as Better Auth's TOTP.
export const totpCode = async (secret: string, at = Date.now()) => {
	const counter = Math.floor(at / 30_000);
	const message = new Uint8Array(8);
	new DataView(message.buffer).setUint32(4, counter);
	const key = await crypto.subtle.importKey(
		"raw",
		base32Decode(secret),
		{ name: "HMAC", hash: "SHA-1" },
		false,
		["sign"],
	);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
	const offset = (mac[mac.length - 1] ?? 0) & 0xf;
	const binary =
		(((mac[offset] ?? 0) & 0x7f) << 24) |
		((mac[offset + 1] ?? 0) << 16) |
		((mac[offset + 2] ?? 0) << 8) |
		(mac[offset + 3] ?? 0);
	return String(binary % 1_000_000).padStart(6, "0");
};

// Turns on TOTP through the endpoints the account page uses; returns the
// session that comes out of it and the secret.
export const enableTotp = async (t: TestConvex, session: Session) => {
	const enable = await authFetch(t, "/two-factor/enable", {
		body: { password: PASSWORD },
		cookie: session.cookie,
	});
	expect(enable.status).toBe(200);
	const { totpURI } = (await enable.json()) as { totpURI: string };
	const secret = new URL(totpURI).searchParams.get("secret") ?? "";
	const verify = await authFetch(t, "/two-factor/verify-totp", {
		body: { code: await totpCode(secret) },
		cookie: session.cookie,
	});
	expect(verify.status).toBe(200);
	const cookie = withCookies(session.cookie, verify);
	const current = await authFetch(t, "/get-session", { cookie });
	const body = (await current.json()) as { session: { id: string } };
	return {
		secret,
		session: { ...session, cookie, sessionId: body.session.id },
	};
};

const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

const concat = (...parts: Uint8Array[]) => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
};

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
	new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

const derInteger = (raw: Uint8Array) => {
	let start = 0;
	while (start < raw.length - 1 && raw[start] === 0) start++;
	let bytes = raw.slice(start);
	if ((bytes[0] ?? 0) & 0x80) bytes = concat(new Uint8Array([0]), bytes);
	return concat(new Uint8Array([0x02, bytes.length]), bytes);
};

// A software authenticator: an ES256 key registered as a Better Auth passkey
// row, signing WebAuthn assertions the way a browser's authenticator does.
export const createPasskey = async (
	t: TestConvex,
	userId: string,
	credentialID: string,
) => {
	const keys = (await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
	const decode = (value: string | undefined) =>
		Uint8Array.from(
			atob((value ?? "").replace(/-/g, "+").replace(/_/g, "/")),
			(c) => c.charCodeAt(0),
		);
	const cose = concat(
		new Uint8Array([
			0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20,
		]),
		decode(jwk.x),
		new Uint8Array([0x22, 0x58, 0x20]),
		decode(jwk.y),
	);
	await t.mutation(components.betterAuth.adapter.create, {
		input: {
			model: "passkey",
			data: {
				userId,
				publicKey: btoa(String.fromCharCode(...cose)),
				credentialID,
				counter: 0,
				deviceType: "singleDevice",
				backedUp: false,
			},
		},
	} as never);
	let counter = 0;
	return async (challenge: string) => {
		counter++;
		const rpIdHash = await sha256(
			new TextEncoder().encode(new URL(AUTH_SITE).hostname),
		);
		const count = new Uint8Array(4);
		new DataView(count.buffer).setUint32(0, counter);
		const authenticatorData = concat(rpIdHash, new Uint8Array([0x05]), count);
		const clientDataJSON = new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge,
				origin: AUTH_SITE,
				crossOrigin: false,
			}),
		);
		const raw = new Uint8Array(
			await crypto.subtle.sign(
				{ name: "ECDSA", hash: "SHA-256" },
				keys.privateKey,
				concat(authenticatorData, await sha256(clientDataJSON)),
			),
		);
		const sequence = concat(
			derInteger(raw.slice(0, 32)),
			derInteger(raw.slice(32)),
		);
		const signature = concat(new Uint8Array([0x30, sequence.length]), sequence);
		return {
			id: credentialID,
			rawId: credentialID,
			type: "public-key",
			response: {
				clientDataJSON: b64url(clientDataJSON),
				authenticatorData: b64url(authenticatorData),
				signature: b64url(signature),
			},
			clientExtensionResults: {},
		};
	};
};

export type Authenticator = Awaited<ReturnType<typeof createPasskey>>;

// The two requests the passkey client makes; `headers` go with the second.
export const usePasskey = async (
	t: TestConvex,
	authenticator: Authenticator,
	cookie: string,
	headers: Record<string, string> = {},
) => {
	const options = await authFetch(t, "/passkey/generate-authenticate-options", {
		cookie,
	});
	expect(options.status).toBe(200);
	const { challenge } = (await options.json()) as { challenge: string };
	return await authFetch(t, "/passkey/verify-authentication", {
		body: { response: await authenticator(challenge) },
		cookie: withCookies(cookie, options),
		headers,
	});
};
