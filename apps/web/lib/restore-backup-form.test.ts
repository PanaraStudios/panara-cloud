import assert from "node:assert/strict";
import { test } from "node:test";
import {
	composeRestoreCredentials,
	restoreDefaults,
	restoreSchema,
} from "./restore-backup-form.ts";

const issues = (target: "panel" | "compose", values = {}) => {
	const result = restoreSchema(target).safeParse({
		...restoreDefaults(),
		...values,
	});
	return result.success
		? []
		: result.error.issues.map((issue) => issue.path.join("."));
};

test("the panel needs only the storage and the file", () => {
	assert.deepEqual(issues("panel"), ["destinationId", "backupFile"]);
});

test("a compose restore needs the service and the engine's sign-in", () => {
	assert.deepEqual(issues("compose"), [
		"destinationId",
		"backupFile",
		"serviceName",
		"databaseName",
		"databaseUser",
	]);
	assert.deepEqual(
		issues("compose", {
			destinationId: "d",
			backupFile: "f",
			serviceName: "db",
			databaseName: "app",
			databaseType: "mysql",
		}),
		["databasePassword"],
	);
});

test("each engine sends its own sign-in", () => {
	const values = {
		...restoreDefaults(),
		databaseUser: "u",
		databasePassword: "p",
	};
	assert.deepEqual(composeRestoreCredentials(values), { databaseUser: "u" });
	assert.deepEqual(
		composeRestoreCredentials({ ...values, databaseType: "mongo" }),
		{ databaseUser: "u", databasePassword: "p" },
	);
	assert.deepEqual(
		composeRestoreCredentials({ ...values, databaseType: "mysql" }),
		{ databasePassword: "p" },
	);
});
