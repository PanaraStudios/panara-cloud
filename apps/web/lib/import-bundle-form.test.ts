import assert from "node:assert/strict";
import { test } from "node:test";
import {
	importBundleDefaults,
	importBundleSchema,
	importBundleServerId,
	LOCAL_SERVER,
} from "./import-bundle-form.ts";

const issues = (values: Partial<ReturnType<typeof importBundleDefaults>>) => {
	const result = importBundleSchema.safeParse({
		...importBundleDefaults("shop"),
		...values,
	});
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues
					.toReversed()
					.map((issue) => [issue.path.join("."), issue.message]),
			);
};

test("a new import starts on the host with the project's slug", () => {
	assert.deepEqual(importBundleDefaults("shop"), {
		name: "",
		appName: "shop-",
		base64: "",
		serverId: LOCAL_SERVER,
	});
});

test("an empty form names each field that is missing", () => {
	const found = issues({ appName: "" });
	assert.equal(found.name, "Enter a name for the service");
	assert.equal(found.appName, "Enter an app name");
	assert.equal(found.base64, "Paste the bundle to load");
});

test("the app name follows the container naming rule", () => {
	assert.ok(issues({ appName: "shop-" }).appName);
	assert.equal(
		issues({ name: "Shop", appName: "shop-api", base64: "e30=" }).appName,
		undefined,
	);
});

test("the host is sent as no server", () => {
	assert.equal(importBundleServerId(LOCAL_SERVER), undefined);
	assert.equal(importBundleServerId(""), undefined);
	assert.equal(importBundleServerId("abc123"), "abc123");
});
