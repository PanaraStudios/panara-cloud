import assert from "node:assert/strict";
import { test } from "node:test";
import {
	hostFileState,
	type MountFormValues,
	mountDefaults,
	mountInput,
	mountLanguage,
	mountSchema,
	mountValues,
} from "./mount-form.ts";

const issues = (
	kind: Parameters<typeof mountSchema>[0],
	values: Partial<MountFormValues>,
) => {
	const result = mountSchema(kind).safeParse({
		...mountDefaults(null),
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

test("a new mount starts as the linked type, else a file", () => {
	assert.equal(mountDefaults("volume").type, "volume");
	assert.equal(mountDefaults("bind").type, "bind");
	assert.equal(mountDefaults("nonsense").type, "file");
	assert.equal(mountDefaults(null).type, "file");
});

test("the mount path must be absolute, except a Compose file", () => {
	assert.equal(
		issues("application", { type: "file", filePath: "a.env" }).mountPath,
		"Enter the path in the container",
	);
	assert.equal(
		issues("application", {
			type: "volume",
			source: "data",
			mountPath: "app/data",
		}).mountPath,
		"The mount path must be absolute, like /etc/app/config.yml",
	);
	assert.deepEqual(issues("compose", { type: "file", filePath: "a.env" }), {});
	assert.equal(
		issues("compose", { type: "volume", source: "data" }).mountPath,
		"Enter the path in the container",
	);
});

test("a file's name is asked for only once the path is right", () => {
	assert.deepEqual(issues("application", { type: "file" }), {
		mountPath: "Enter the path in the container",
	});
});

test("each type needs its source", () => {
	assert.equal(
		issues("application", { type: "volume", mountPath: "/data" }).source,
		"Name the volume",
	);
	assert.equal(
		issues("application", {
			type: "bind",
			mountPath: "/data",
			source: "srv",
		}).source,
		"The host path must be absolute, like /srv/data",
	);
	// A file takes its name from the mount path when none is given.
	assert.deepEqual(
		issues("application", { type: "file", mountPath: "/etc/app/x.yml" }),
		{},
	);
	assert.equal(
		issues("compose", { type: "file" }).filePath,
		"Give the file a name",
	);
});

test("the mount sent matches what was typed, trimmed", () => {
	assert.deepEqual(
		mountInput({
			...mountDefaults("file"),
			mountPath: " /etc/app/config.yml ",
			content: "a: 1\n",
		}),
		{
			type: "file",
			filePath: "config.yml",
			content: "a: 1\n",
			mountPath: "/etc/app/config.yml",
		},
	);
	assert.deepEqual(
		mountInput({
			...mountDefaults("volume"),
			source: " web-data ",
			mountPath: "/app/data",
		}),
		{ type: "volume", volumeName: "web-data", mountPath: "/app/data" },
	);
	assert.deepEqual(
		mountInput({
			...mountDefaults("bind"),
			source: "/srv/data",
			mountPath: "/data",
		}),
		{ type: "bind", hostPath: "/srv/data", mountPath: "/data" },
	);
});

test("a saved mount fills the form", () => {
	assert.deepEqual(
		mountValues({
			type: "file",
			mountPath: "/etc/x.env",
			filePath: "x.env",
			content: null,
		}),
		{
			type: "file",
			mountPath: "/etc/x.env",
			source: "",
			filePath: "x.env",
			content: "",
		},
	);
	assert.equal(
		mountValues({ type: "bind", mountPath: "/d", hostPath: "/srv" }).source,
		"/srv",
	);
	assert.equal(mountLanguage("docker.YAML"), "yaml");
	assert.equal(mountLanguage("app.env"), "properties");
});

test("the server's copy of a file is mentioned only when it differs", () => {
	assert.equal(hostFileState("a=1\n", null, "a=1\n"), null);
	assert.equal(hostFileState("a=1\n", "a=1\n", "a=1\n"), null);
	assert.equal(hostFileState("a=1\n", "a=2\n", "a=1\n"), "differs");
	assert.equal(hostFileState("a=1\n", "a=2\n", "edited"), "differs");
	assert.equal(hostFileState("a=1\n", "a=2\n", "a=2\n"), "loaded");
});
