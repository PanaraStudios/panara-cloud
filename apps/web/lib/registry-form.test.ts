import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isRegistryHost,
	registryDefaults,
	registryFields,
	registrySchema,
	registryServerId,
	registryValues,
} from "./registry-form.ts";

const issues = (creating: boolean, values: object) => {
	const result = registrySchema(creating).safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("creating needs a name, a username and a password", () => {
	assert.deepEqual(Object.keys(issues(true, registryDefaults())).sort(), [
		"password",
		"registryName",
		"username",
	]);
	assert.deepEqual(Object.keys(issues(false, registryDefaults())).sort(), [
		"registryName",
		"username",
	]);
});

test("the host is a bare hostname with an optional port", () => {
	for (const host of ["", "ghcr.io", "registry.example.com:5000", "[::1]"]) {
		assert.equal(isRegistryHost(host), true, host);
	}
	for (const host of ["https://ghcr.io", "ghcr.io/org", "-bad.example"]) {
		assert.equal(isRegistryHost(host), false, host);
	}
});

test("what is saved: an empty password and no server are left out", () => {
	const values = {
		...registryValues({
			registryName: "GHCR",
			registryUrl: "ghcr.io",
			username: "ci",
		}),
		serverId: "none",
	};
	assert.deepEqual(registryFields(values), {
		registryName: "GHCR",
		username: "ci",
		registryUrl: "ghcr.io",
		imagePrefix: "",
		password: undefined,
		serverId: undefined,
	});
	assert.equal(registryFields({ ...values, password: "t" }).password, "t");
	assert.equal(registryServerId("srv1"), "srv1");
	assert.equal(registryServerId(""), undefined);
});
