import assert from "node:assert/strict";
import { test } from "node:test";
import {
	externalAccessInput,
	externalAccessSchema,
	externalAccessValues,
	externalConnectionUrl,
} from "./external-access-form.ts";

test("stored ports become text, and an empty port is sent as null", () => {
	const values = externalAccessValues({ externalPort: 5433 });
	assert.deepEqual(values, {
		externalPort: "5433",
		externalGRPCPort: "",
		externalAdminPort: "",
	});
	assert.deepEqual(externalAccessInput("postgres", values), {
		externalPort: 5433,
	});
	assert.deepEqual(
		externalAccessInput("libsql", { ...values, externalPort: "" }),
		{ externalPort: null, externalGRPCPort: null, externalAdminPort: null },
	);
});

test("ports stay in range", () => {
	const ok = externalAccessValues({});
	assert.equal(externalAccessSchema.safeParse(ok).success, true);
	assert.equal(
		externalAccessSchema.safeParse({ ...ok, externalPort: "70000" }).success,
		false,
	);
	assert.equal(
		externalAccessSchema.safeParse({ ...ok, externalPort: "54a" }).success,
		false,
	);
});

test("each engine's connection URL", () => {
	const data = {
		databaseUser: "u",
		databasePassword: "p",
		databaseName: "db",
		serverIp: "203.0.113.10",
	};
	assert.equal(
		externalConnectionUrl("postgres", data, 5433),
		"postgresql://u:p@203.0.113.10:5433/db",
	);
	assert.equal(
		externalConnectionUrl("mongo", data, 27017),
		"mongodb://u:p@203.0.113.10:27017/?authSource=admin&directConnection=true",
	);
	assert.equal(
		externalConnectionUrl("mongo", { ...data, replicaSets: true }, 1),
		"mongodb://u:p@203.0.113.10:1/?authSource=admin",
	);
	assert.equal(
		externalConnectionUrl("redis", data, 6379),
		"redis://default:p@203.0.113.10:6379",
	);
	assert.equal(
		externalConnectionUrl("libsql", data, 8080),
		"http://u:p@203.0.113.10:8080",
	);
});
