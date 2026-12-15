import { ConvexError } from "convex/values";

const toBase64 = (bytes: Uint8Array): string => {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
};

const fromBase64 = (value: string): Uint8Array<ArrayBuffer> =>
	Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

const keyBytes = (): Uint8Array<ArrayBuffer> => {
	const raw = process.env.SECRETS_KEY;
	if (!raw) {
		throw new ConvexError("SECRETS_KEY is not configured");
	}
	const bytes = fromBase64(raw);
	if (bytes.length !== 32) {
		throw new ConvexError("SECRETS_KEY must be 32 bytes, base64-encoded");
	}
	return bytes;
};

const importKey = (): Promise<CryptoKey> =>
	crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, [
		"encrypt",
		"decrypt",
	]);

// Call from actions only: mutations use a seeded PRNG, and IVs must be unique.
export const encryptSecret = async (
	plaintext: string,
): Promise<{ iv: string; ciphertext: string }> => {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		await importKey(),
		new TextEncoder().encode(plaintext),
	);
	return { iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
};

export const decryptSecret = async (secret: {
	iv: string;
	ciphertext: string;
}): Promise<string> => {
	const plaintext = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: fromBase64(secret.iv) },
		await importKey(),
		fromBase64(secret.ciphertext),
	);
	return new TextDecoder().decode(plaintext);
};

const HMAC = { name: "HMAC", hash: "SHA-256" };

// Its own key for each purpose, derived from SECRETS_KEY, so a MAC made for
// one kind of text proves nothing about another and the encryption key
// itself signs nothing.
const macKey = async (purpose: string): Promise<CryptoKey> => {
	const root = await crypto.subtle.importKey("raw", keyBytes(), HMAC, false, [
		"sign",
	]);
	const derived = await crypto.subtle.sign(
		"HMAC",
		root,
		new TextEncoder().encode(purpose),
	);
	return crypto.subtle.importKey("raw", derived, HMAC, false, [
		"sign",
		"verify",
	]);
};

// For text the backend hands out and must recognize when it comes back.
// Unlike encryptSecret it needs no randomness, so queries can call it.
export const macOf = async (purpose: string, text: string): Promise<string> =>
	toBase64(
		new Uint8Array(
			await crypto.subtle.sign(
				"HMAC",
				await macKey(purpose),
				new TextEncoder().encode(text),
			),
		),
	);

export const macMatches = async (
	purpose: string,
	text: string,
	mac: string,
): Promise<boolean> => {
	let given: Uint8Array<ArrayBuffer>;
	try {
		given = fromBase64(mac);
	} catch {
		return false;
	}
	return await crypto.subtle.verify(
		"HMAC",
		await macKey(purpose),
		given,
		new TextEncoder().encode(text),
	);
};

export const sha256Hex = async (value: string): Promise<string> => {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
};
