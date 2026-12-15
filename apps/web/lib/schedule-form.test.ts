import assert from "node:assert/strict";
import { test } from "node:test";
import {
	hostScheduleType,
	initialScheduleHost,
	scheduleDefaults,
	scheduleFields,
	scheduleSchema,
	scheduleTarget,
	scheduleValues,
} from "./schedule-form.ts";

const issues = (type: Parameters<typeof scheduleSchema>[0], values = {}) => {
	const result = scheduleSchema(type).safeParse({
		...scheduleDefaults(),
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

test("a service schedule needs a name, a schedule and a command", () => {
	assert.deepEqual(Object.keys(issues("application")), [
		"name",
		"cronExpression",
		"command",
	]);
	assert.deepEqual(Object.keys(issues("compose")), [
		"name",
		"cronExpression",
		"serviceName",
		"command",
	]);
});

test("a host schedule needs a script instead of a command", () => {
	assert.deepEqual(Object.keys(issues("panel")), [
		"name",
		"cronExpression",
		"script",
	]);
});

test("a host schedule sends its script and no command", () => {
	const values = {
		...scheduleDefaults(),
		name: "n",
		cronExpression: "0 3 * * *",
		command: "ignored",
		script: "echo hi",
	};
	assert.deepEqual(scheduleFields(values, "server"), {
		name: "n",
		description: undefined,
		cronExpression: "0 3 * * *",
		timezone: undefined,
		shellType: "bash",
		command: "",
		script: "echo hi",
		enabled: true,
	});
	assert.equal(scheduleFields(values, "application").script, undefined);
	assert.equal(scheduleFields(values, "application").command, "ignored");
});

test("the target names what the schedule is attached to", () => {
	const values = { ...scheduleDefaults(), serviceName: "web" };
	assert.deepEqual(scheduleTarget("compose", "c1", values), {
		kind: "compose",
		composeId: "c1",
		serviceName: "web",
	});
	assert.deepEqual(scheduleTarget("panel", "panel", values), {
		kind: "panel",
	});
	assert.deepEqual(scheduleTarget("application", "a1", values), {
		kind: "application",
		applicationId: "a1",
	});
});

test("a stored schedule fills the form", () => {
	const values = scheduleValues({
		name: "n",
		cronExpression: "@daily",
		shellType: "sh",
		command: "x",
		enabled: false,
		timezone: "Europe/Paris",
		target: { kind: "compose", serviceName: "db" },
	});
	assert.equal(values.serviceName, "db");
	assert.equal(values.timezone, "Europe/Paris");
	assert.equal(values.description, "");
	assert.equal(values.script, "");
});

test("a host chosen in the form is required, and only there", () => {
	const values = {
		...scheduleDefaults(),
		name: "Prune",
		cronExpression: "0 3 * * *",
		script: "docker system prune -f",
	};
	const picked = scheduleSchema("server", true).safeParse(values);
	assert.equal(picked.success, false);
	assert.deepEqual(
		picked.error?.issues.map((issue) => [issue.path.join("."), issue.message]),
		[["host", "Choose where the script runs"]],
	);
	assert.equal(scheduleSchema("server").safeParse(values).success, true);
	assert.equal(
		scheduleSchema("panel", true).safeParse({ ...values, host: "panel" })
			.success,
		true,
	);
	assert.equal(hostScheduleType("panel"), "panel");
	assert.equal(hostScheduleType("j57abc"), "server");
});

test("a new host schedule starts on the host asked for, else the panel host", () => {
	const offered = ["panel", "s1", "s2"];
	assert.deepEqual(initialScheduleHost("s2", offered), {
		host: "s2",
		unknown: false,
	});
	assert.deepEqual(initialScheduleHost(null, offered), {
		host: "panel",
		unknown: false,
	});
	assert.deepEqual(initialScheduleHost("", offered), {
		host: "panel",
		unknown: false,
	});
	// Not offered: gone, or not one the member may schedule on.
	assert.deepEqual(initialScheduleHost("s9", offered), {
		host: "",
		unknown: true,
	});
	assert.deepEqual(initialScheduleHost("panel", ["s1"]), {
		host: "",
		unknown: true,
	});
	assert.deepEqual(initialScheduleHost(null, ["s1"]), {
		host: "s1",
		unknown: false,
	});
	assert.deepEqual(initialScheduleHost(null, ["s1", "s2"]), {
		host: "",
		unknown: false,
	});
});
