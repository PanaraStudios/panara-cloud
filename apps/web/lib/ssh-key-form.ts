import { z } from "zod";

/** The SSH key form: plain strings, one set of values for creating and
    editing. Editing changes only the name and description; the private key
    never leaves the server once stored. */
export type SshKeyFormValues = {
	name: string;
	description: string;
	publicKey: string;
	privateKey: string;
};

export function sshKeyDefaults(): SshKeyFormValues {
	return { name: "", description: "", publicKey: "", privateKey: "" };
}

export function sshKeyValues(stored: {
	name: string;
	description?: string | null;
	publicKey: string;
}): SshKeyFormValues {
	return {
		name: stored.name,
		description: stored.description ?? "",
		publicKey: stored.publicKey,
		privateKey: "",
	};
}

const PUBLIC_KEY = [
	/^ssh-rsa\s+([A-Za-z0-9+/=]+)\s*(.*)?\s*$/,
	/^ssh-ed25519\s+([A-Za-z0-9+/=]+)\s*(.*)?\s*$/,
];
const PRIVATE_KEY = [
	/^-----BEGIN RSA PRIVATE KEY-----\n([A-Za-z0-9+/=\n]+)-----END RSA PRIVATE KEY-----\s*$/,
	/^-----BEGIN OPENSSH PRIVATE KEY-----\n([A-Za-z0-9+/=\n]+)-----END OPENSSH PRIVATE KEY-----\s*$/,
];

export const isPublicKey = (key: string) =>
	PUBLIC_KEY.some((pattern) => pattern.test(key));
export const isPrivateKey = (key: string) =>
	PRIVATE_KEY.some((pattern) => pattern.test(key));

export function sshKeySchema(creating: boolean) {
	const keyPair = creating
		? {
				privateKey: z
					.string()
					.min(1, {
						error: "Paste the private key, or generate a pair",
						abort: true,
					})
					.refine(
						isPrivateKey,
						"Paste the whole private key, from its BEGIN line to its END line",
					),
				publicKey: z
					.string()
					.min(1, {
						error: "Paste the public key, or generate a pair",
						abort: true,
					})
					.refine(
						isPublicKey,
						"Paste a public key that starts with ssh-ed25519 or ssh-rsa",
					),
			}
		: { privateKey: z.string(), publicKey: z.string() };
	return z.object({
		name: z.string().trim().min(1, "Enter a name for the key"),
		description: z.string(),
		...keyPair,
	});
}

/** The file a key downloads as: `id_ed25519` or `id_rsa` after the key's
    name (and its id once saved), `.pub` for the public half. */
export function keyFileName(
	keyType: "private" | "public",
	values: { name: string; publicKey: string },
	sshKeyId?: string,
) {
	const algorithm = values.publicKey.startsWith("ssh-ed25519")
		? "id_ed25519"
		: "id_rsa";
	const extension = keyType === "public" ? ".pub" : "";
	return values.name
		? `${values.name}${sshKeyId ? `_${sshKeyId}` : ""}_${keyType}_${algorithm}${extension}`
		: `${algorithm}${extension}`;
}
