import assert from "node:assert/strict";
import { test } from "node:test";
import {
	appCommandInput,
	appCommandSchema,
	appCommandValues,
	composeCommandValues,
	databaseCommandInput,
	databaseCommandSchema,
	databaseCommandValues,
	postgresDataPath,
	postgresMountMismatch,
} from "./run-command-form.ts";

test("an application's command round-trips with its arguments", () => {
	const values = appCommandValues({ command: "/bin/sh", args: ["-c", "ls"] });
	assert.deepEqual(values, {
		command: "/bin/sh",
		args: [{ value: "-c" }, { value: "ls" }],
	});
	assert.deepEqual(appCommandInput(values), {
		command: "/bin/sh",
		args: ["-c", "ls"],
	});
	assert.deepEqual(appCommandValues({}), { command: "", args: [] });
});

test("an empty argument row asks to be filled or removed", () => {
	const result = appCommandSchema.safeParse({
		command: "",
		args: [{ value: "" }],
	});
	assert.equal(result.success, false);
	assert.equal(
		result.error?.issues[0]?.message,
		"Enter the argument, or remove it",
	);
});

test("a stack's command defaults to empty with pulling off", () => {
	assert.deepEqual(composeCommandValues({ command: null }), {
		command: "",
		pullImages: false,
	});
});

test("a database sends no command as null, and needs an image", () => {
	assert.deepEqual(
		databaseCommandInput(databaseCommandValues({ dockerImage: "redis:7" })),
		{ dockerImage: "redis:7", command: null, args: [] },
	);
	assert.equal(
		databaseCommandSchema.safeParse(databaseCommandValues({})).success,
		false,
	);
});

test("a Postgres image is checked against its data volume", () => {
	assert.equal(postgresDataPath("postgres:17"), "/var/lib/postgresql/data");
	assert.equal(
		postgresDataPath("postgres:18"),
		"/var/lib/postgresql/18/docker",
	);
	const mounts = [{ type: "volume", mountPath: "/var/lib/postgresql/data" }];
	assert.equal(postgresMountMismatch("postgres:17", mounts), null);
	assert.deepEqual(postgresMountMismatch("postgres:18", mounts), {
		expectedPath: "/var/lib/postgresql/18/docker",
		currentPath: "/var/lib/postgresql/data",
	});
	assert.equal(postgresMountMismatch("postgres:18", []), null);
});
