import assert from "node:assert/strict";
import { test } from "node:test";
import {
	destinationDefaults,
	destinationDraft,
	destinationFields,
	destinationSchema,
	destinationValues,
} from "./destination-form.ts";

const issues = (creating: boolean, values: object) => {
	const result = destinationSchema(creating).safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

const filled = {
	...destinationDefaults(),
	name: "Backups",
	provider: "AWS",
	endpoint: "https://s3.example.test",
	bucket: "backups",
	accessKeyId: "AKIA",
	secretAccessKey: "secret",
};

test("an empty form names what is missing; region is optional", () => {
	assert.deepEqual(Object.keys(issues(true, destinationDefaults())).sort(), [
		"accessKeyId",
		"bucket",
		"endpoint",
		"name",
		"provider",
		"secretAccessKey",
	]);
	assert.deepEqual(issues(true, filled), {});
});

test("editing, the secret may stay empty", () => {
	assert.deepEqual(issues(false, { ...filled, secretAccessKey: "" }), {});
});

test("flags must look like rclone flags", () => {
	const bad = issues(true, { ...filled, additionalFlags: [{ value: "-x" }] });
	assert.ok(bad["additionalFlags.0.value"]);
	assert.deepEqual(
		issues(true, {
			...filled,
			additionalFlags: [{ value: "--s3-sign-accept-encoding=false" }],
		}),
		{},
	);
});

test("stored values round trip without the secret", () => {
	const values = destinationValues({
		name: "Backups",
		provider: "AWS",
		endpoint: "https://s3.example.test",
		bucket: "backups",
		region: "eu-west-1",
		accessKey: "AKIA",
		additionalFlags: ["--a=b"],
	});
	assert.equal(values.secretAccessKey, "");
	assert.deepEqual(values.additionalFlags, [{ value: "--a=b" }]);
	assert.deepEqual(destinationFields(values), {
		provider: "AWS",
		accessKey: "AKIA",
		bucket: "backups",
		endpoint: "https://s3.example.test",
		name: "Backups",
		region: "eu-west-1",
		additionalFlags: ["--a=b"],
	});
});

test("the test draft is named Test and leaves out an empty secret", () => {
	const draft = destinationDraft({ ...filled, secretAccessKey: "" });
	assert.equal(draft.name, "Test");
	assert.equal(draft.secretAccessKey, undefined);
});
