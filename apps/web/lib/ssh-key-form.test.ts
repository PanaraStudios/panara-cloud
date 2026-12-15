import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isPrivateKey,
	isPublicKey,
	keyFileName,
	sshKeyDefaults,
	sshKeySchema,
	sshKeyValues,
} from "./ssh-key-form.ts";

const PUBLIC = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample test@host";
const PRIVATE =
	"-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----\n";

const issues = (creating: boolean, values: object) => {
	const result = sshKeySchema(creating).safeParse({
		...sshKeyDefaults(),
		...values,
	});
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("creating asks for a name and both halves of the pair", () => {
	assert.deepEqual(issues(true, {}), {
		name: "Enter a name for the key",
		privateKey: "Paste the private key, or generate a pair",
		publicKey: "Paste the public key, or generate a pair",
	});
	assert.deepEqual(
		issues(true, { name: "Deploy", publicKey: PUBLIC, privateKey: PRIVATE }),
		{},
	);
});

test("keys in the wrong shape are named plainly", () => {
	const found = issues(true, {
		name: "Deploy",
		publicKey: "ecdsa-sha2 AAAA",
		privateKey: "not a key",
	});
	assert.match(found.publicKey, /starts with ssh-ed25519 or ssh-rsa/);
	assert.match(found.privateKey, /BEGIN line to its END line/);
});

test("the key patterns accept RSA and ED25519", () => {
	assert.ok(isPublicKey("ssh-rsa AAAAB3NzaC1yc2E= me"));
	assert.ok(isPublicKey(PUBLIC));
	assert.ok(isPrivateKey(PRIVATE));
	assert.ok(
		isPrivateKey(
			"-----BEGIN RSA PRIVATE KEY-----\nMIIEow==\n-----END RSA PRIVATE KEY-----",
		),
	);
	assert.ok(!isPublicKey(""));
});

test("editing checks only the name", () => {
	assert.deepEqual(issues(false, { name: "Deploy" }), {});
	assert.deepEqual(issues(false, { name: " " }), {
		name: "Enter a name for the key",
	});
});

test("a stored key fills the form without its private half", () => {
	assert.deepEqual(sshKeyValues({ name: "Deploy", publicKey: PUBLIC }), {
		name: "Deploy",
		description: "",
		publicKey: PUBLIC,
		privateKey: "",
	});
});

test("downloads are named after the key and its algorithm", () => {
	assert.equal(
		keyFileName("public", { name: "", publicKey: PUBLIC }),
		"id_ed25519.pub",
	);
	assert.equal(
		keyFileName("private", { name: "Deploy", publicKey: "ssh-rsa AAAA" }),
		"Deploy_private_id_rsa",
	);
	assert.equal(
		keyFileName("public", { name: "Deploy", publicKey: PUBLIC }, "k1"),
		"Deploy_k1_public_id_ed25519.pub",
	);
});
