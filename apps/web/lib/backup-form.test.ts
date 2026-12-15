import assert from "node:assert/strict";
import { test } from "node:test";
import {
	backupDefaults,
	backupPassword,
	backupSchema,
	panelBackupFields,
	panelBackupValues,
	serviceBackupFields,
	serviceBackupValues,
} from "./backup-form.ts";

const filled = {
	...backupDefaults("database", "postgres"),
	database: "orders",
	schedule: "0 3 * * *",
	destinationId: "dest1",
};

const issues = (creating: boolean, values: object) => {
	const result = backupSchema(creating).safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("defaults: the panel and libSQL fix the database, everything else starts empty", () => {
	assert.equal(
		backupDefaults("database", "web-server").database,
		"panara-cloud",
	);
	assert.equal(backupDefaults("database", "libsql").database, "iku.db");
	const postgres = backupDefaults("database", "postgres");
	assert.equal(postgres.database, "");
	assert.equal(postgres.prefix, "/");
	assert.equal(postgres.enabled, true);
	assert.equal(postgres.includeEncryptionKey, true);
	assert.equal(postgres.keepLatestCount, "");
});

test("an empty form names what is missing", () => {
	const found = issues(true, backupDefaults("database", "postgres"));
	assert.deepEqual(Object.keys(found).sort(), [
		"database",
		"destinationId",
		"schedule",
	]);
});

test("a filled database form passes", () => {
	assert.deepEqual(issues(true, filled), {});
});

test("the file name must start with a letter or number and stay short", () => {
	assert.ok(issues(true, { ...filled, customName: "-nightly" }).customName);
	assert.ok(issues(true, { ...filled, customName: "a b" }).customName);
	assert.ok(
		issues(true, { ...filled, customName: "x".repeat(101) }).customName,
	);
	assert.deepEqual(
		issues(true, { ...filled, customName: "orders_1.v2-x" }),
		{},
	);
	assert.deepEqual(issues(true, { ...filled, customName: "  nightly  " }), {});
});

test("keep-latest takes a number or nothing", () => {
	assert.ok(
		issues(true, { ...filled, keepLatestCount: "ten" }).keepLatestCount,
	);
	assert.deepEqual(issues(true, { ...filled, keepLatestCount: "14" }), {});
	assert.equal(
		serviceBackupFields({ ...filled, keepLatestCount: "" }).keepLatestCount,
		undefined,
	);
	assert.equal(
		serviceBackupFields({ ...filled, keepLatestCount: "0" }).keepLatestCount,
		undefined,
	);
	assert.equal(
		serviceBackupFields({ ...filled, keepLatestCount: "14" }).keepLatestCount,
		14,
	);
});

test("compose: service and credentials per engine; passwords only when creating", () => {
	const compose = {
		...backupDefaults("compose", "mariadb"),
		...filled,
		backupType: "compose",
		databaseType: "mariadb",
	};
	assert.deepEqual(Object.keys(issues(true, compose)).sort(), [
		"databasePassword",
		"databaseUser",
		"serviceName",
	]);
	assert.deepEqual(Object.keys(issues(false, compose)).sort(), [
		"databaseUser",
		"serviceName",
	]);
	const postgres = { ...compose, databaseType: "postgres", serviceName: "db" };
	assert.deepEqual(Object.keys(issues(true, postgres)), ["databaseUser"]);
	const mysql = { ...compose, databaseType: "mysql", serviceName: "db" };
	assert.equal(
		issues(true, mysql).databasePassword,
		"Enter the MySQL root password",
	);
	assert.equal(issues(true, mysql).databaseUser, undefined);
});

test("service fields: compose sends its service and user, a database neither", () => {
	assert.deepEqual(
		serviceBackupFields({
			...filled,
			customName: " nightly ",
			serviceName: "x",
			databaseUser: "u",
		}),
		{
			databaseType: "postgres",
			database: "orders",
			destinationId: "dest1",
			cronExpression: "0 3 * * *",
			enabled: true,
			prefix: "/",
			customName: "nightly",
			keepLatestCount: undefined,
			serviceName: undefined,
			databaseUser: undefined,
		},
	);
	const compose = {
		...filled,
		backupType: "compose" as const,
		serviceName: "db",
	};
	assert.equal(
		serviceBackupFields({ ...compose, databaseUser: "app" }).databaseUser,
		"app",
	);
	assert.equal(
		serviceBackupFields({
			...compose,
			databaseType: "mysql",
			databaseUser: "app",
		}).databaseUser,
		"root",
	);
	assert.equal(serviceBackupFields(compose).serviceName, "db");
	assert.equal(
		serviceBackupFields({ ...compose, customName: "" }).customName,
		undefined,
	);
});

test("the password goes to setCredentials only for compose engines that have one", () => {
	const compose = {
		...filled,
		backupType: "compose" as const,
		databasePassword: "pw",
	};
	assert.equal(backupPassword(compose), null, "postgres has no password field");
	assert.equal(backupPassword({ ...compose, databaseType: "mongo" }), "pw");
	assert.equal(
		backupPassword({ ...compose, databaseType: "mongo", databasePassword: "" }),
		null,
	);
	assert.equal(
		backupPassword({
			...filled,
			databaseType: "mariadb",
			databasePassword: "pw",
		}),
		null,
	);
});

test("stored schedules become form values and back", () => {
	const values = serviceBackupValues({
		owner: { kind: "compose" },
		databaseType: "mongo",
		database: "app",
		serviceName: "mongo",
		databaseUser: "admin",
		cronExpression: "0 0 * * 0",
		enabled: false,
		destinationId: "d",
		prefix: "/x",
		keepLatestCount: 3,
	});
	assert.equal(values.backupType, "compose");
	assert.equal(values.databasePassword, "");
	assert.equal(values.keepLatestCount, "3");
	assert.equal(values.customName, "");
	const panel = panelBackupValues({
		cronExpression: "@daily",
		enabled: true,
		destinationId: "d",
		prefix: "/",
	});
	assert.equal(panel.database, "panara-cloud");
	assert.equal(panel.includeEncryptionKey, false);
	assert.deepEqual(panelBackupFields(panel), {
		destinationId: "d",
		cronExpression: "@daily",
		enabled: true,
		prefix: "/",
		keepLatestCount: undefined,
		includeEncryptionKey: false,
	});
});
