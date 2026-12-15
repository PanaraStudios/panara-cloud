import assert from "node:assert/strict";
import { test } from "node:test";
import {
	volumeBackupDefaults,
	volumeBackupFields,
	volumeBackupSchema,
	volumeBackupValues,
	volumeNameError,
} from "./volume-backup-form.ts";

const issues = (compose: boolean, values = {}) => {
	const result = volumeBackupSchema(compose).safeParse({
		...volumeBackupDefaults(),
		...values,
	});
	return result.success
		? []
		: result.error.issues.map((issue) => issue.path.join("."));
};

test("an empty form asks for each required field", () => {
	assert.deepEqual(issues(false), [
		"name",
		"volumeName",
		"destinationId",
		"cronExpression",
	]);
	assert.deepEqual(issues(true), [
		"name",
		"serviceName",
		"volumeName",
		"destinationId",
		"cronExpression",
	]);
});

test("the volume name and the count are checked", () => {
	assert.equal(volumeNameError("data_1.x-y"), null);
	assert.notEqual(volumeNameError("-data"), null);
	assert.deepEqual(
		issues(false, {
			name: "n",
			volumeName: "v",
			destinationId: "d",
			cronExpression: "@daily",
			keepLatestCount: "0",
		}),
		["keepLatestCount"],
	);
});

test("an empty count keeps every backup", () => {
	const values = { ...volumeBackupDefaults(), keepLatestCount: "" };
	assert.equal(volumeBackupFields(values).keepLatestCount, undefined);
	assert.equal(
		volumeBackupFields({ ...values, keepLatestCount: "7" }).keepLatestCount,
		7,
	);
	assert.equal(volumeBackupFields(values).serviceName, undefined);
});

test("a stored backup fills the form", () => {
	const values = volumeBackupValues({
		name: "n",
		cronExpression: "@daily",
		volumeName: "data",
		prefix: "p",
		keepLatestCount: 3,
		turnOff: true,
		enabled: false,
		serviceName: "web",
		destinationId: "d",
	});
	assert.equal(values.keepLatestCount, "3");
	assert.equal(values.serviceName, "web");
});
