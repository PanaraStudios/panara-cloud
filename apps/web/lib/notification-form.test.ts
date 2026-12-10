import assert from "node:assert/strict";
import { test } from "node:test";
import {
	notificationDefaults,
	notificationPayload,
	notificationSchema,
	notificationValues,
	switchType,
	typedCredentials,
} from "./notification-form.ts";

const issues = (
	values: object,
	savedType?: Parameters<typeof notificationSchema>[0],
) => {
	const result = notificationSchema(savedType).safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("an empty Slack channel names what is missing", () => {
	assert.deepEqual(Object.keys(issues(notificationDefaults())).sort(), [
		"name",
		"webhookUrl",
	]);
});

test("editing, an empty secret keeps the saved one, but not after a type change", () => {
	const slack = { ...notificationDefaults("slack"), name: "Ops" };
	assert.deepEqual(issues(slack, "slack"), {});
	assert.ok(
		issues({ ...notificationDefaults("discord"), name: "Ops" }, "slack")
			.webhookUrl,
	);
});

test("email checks the port and every address", () => {
	const email = {
		...notificationDefaults("email"),
		name: "Mail",
		smtpServer: "smtp.example.test",
		smtpPort: "70000",
		username: "ops",
		password: "secret",
		fromAddress: "from@example.test",
		toAddresses: [{ address: "ops@example.test" }, { address: "nope" }],
	};
	const found = issues(email);
	assert.ok(found.smtpPort);
	assert.ok(found["toAddresses.1.address"]);
	assert.deepEqual(
		issues({
			...email,
			smtpPort: "587",
			toAddresses: [{ address: "ops@example.test" }],
		}),
		{},
	);
});

test("pushover emergency priority needs retry and expire", () => {
	const pushover = {
		...notificationDefaults("pushover"),
		name: "Phone",
		userKey: "u",
		apiToken: "t",
		priority: "2",
	};
	const found = issues(pushover);
	assert.ok(found.retry);
	assert.ok(found.expire);
	assert.ok(issues({ ...pushover, retry: "10", expire: "60" }).retry);
	assert.deepEqual(issues({ ...pushover, retry: "30", expire: "60" }), {});
	assert.ok(issues({ ...pushover, priority: "3" }).priority);
});

test("the payload parses numbers and trims addresses", () => {
	const payload = notificationPayload({
		...notificationDefaults("email"),
		name: "Mail",
		smtpServer: "smtp.example.test",
		smtpPort: "587",
		username: "ops",
		password: "secret",
		fromAddress: "from@example.test",
		toAddresses: [{ address: " ops@example.test " }],
		appDeploy: true,
	});
	assert.deepEqual(payload.channel, {
		type: "email",
		smtpServer: "smtp.example.test",
		smtpPort: 587,
		username: "ops",
		fromAddress: "from@example.test",
		toAddresses: ["ops@example.test"],
	});
	assert.deepEqual(payload.credentials, { password: "secret" });
	assert.equal(payload.events.appDeploy, true);
	assert.equal(payload.events.serverThreshold, false);
});

test("pushover sends retry and expire only for emergency priority", () => {
	const base = {
		...notificationDefaults("pushover"),
		retry: "30",
		expire: "60",
	};
	assert.deepEqual(notificationPayload({ ...base, priority: "1" }).channel, {
		type: "pushover",
		priority: 1,
		retry: undefined,
		expire: undefined,
	});
	assert.deepEqual(notificationPayload({ ...base, priority: "2" }).channel, {
		type: "pushover",
		priority: 2,
		retry: 30,
		expire: 60,
	});
});

test("custom headers become JSON, empty keys dropped", () => {
	const payload = notificationPayload({
		...notificationDefaults("custom"),
		endpoint: "https://hooks.example.test",
		headers: [
			{ key: "Authorization", value: "Bearer x" },
			{ key: " ", value: "ignored" },
		],
	});
	assert.deepEqual(payload.credentials, {
		headers: JSON.stringify({ Authorization: "Bearer x" }),
	});
	assert.deepEqual(
		notificationPayload(notificationDefaults("custom")).credentials,
		{ headers: "" },
	);
});

test("a saved channel becomes values with empty secrets", () => {
	const values = notificationValues({
		name: "Alerts",
		events: { appDeploy: true, serverThreshold: true },
		channel: {
			type: "gotify",
			serverUrl: "https://gotify.example.test",
			priority: 7,
		},
	});
	assert.equal(values.type, "gotify");
	assert.equal(values.priority, "7");
	assert.equal(values.appToken, "");
	assert.equal(values.decoration, true);
	assert.equal(values.serverThreshold, true);
	assert.equal(values.panelRestart, false);
});

test("switching type keeps name and events, and brings the saved type back", () => {
	const stored = notificationValues({
		name: "Alerts",
		events: { appDeploy: true },
		channel: { type: "telegram", chatId: "42" },
	});
	const toSlack = switchType(
		{ ...stored, dockerCleanup: true },
		"slack",
		stored,
	);
	assert.equal(toSlack.chatId, "");
	assert.equal(toSlack.name, "Alerts");
	assert.equal(toSlack.dockerCleanup, true);
	const back = switchType(toSlack, "telegram", stored);
	assert.equal(back.chatId, "42");
	assert.equal(back.dockerCleanup, true);
	assert.deepEqual(switchType(stored, "email", null).toAddresses, [
		{ address: "" },
	]);
});

test("only typed secrets are sent when editing", () => {
	assert.deepEqual(typedCredentials({ userKey: "u", apiToken: " " }), {
		userKey: "u",
	});
});
