import assert from "node:assert/strict";
import { test } from "node:test";
import {
	agentsUsingProvider,
	type CredentialField,
	credentialChanges,
	missingFields,
	sentenceLabel,
	telemetryDefaults,
	telemetryPayload,
	telemetryValues,
	visibleFields,
} from "./telemetry-form.ts";

const LOKI: CredentialField[] = [
	{ key: "endpoint", label: "Endpoint", required: true },
	{ key: "username", label: "User / Instance ID" },
	{ key: "apiKey", label: "Password / API Token", type: "password" },
	{ key: "metricsIndex", label: "Metrics index", signal: "metrics" },
];

const values = (over: object = {}) => ({
	...telemetryDefaults(),
	name: "Loki",
	providerType: "loki",
	signals: "logs",
	...over,
});

test("labels read in sentence case and keep acronyms", () => {
	assert.equal(sentenceLabel("Source Token"), "Source token");
	assert.equal(sentenceLabel("Access Key ID"), "Access key ID");
	assert.equal(sentenceLabel("Password / API Token"), "Password / API token");
	assert.equal(sentenceLabel("URL"), "URL");
});

test("fields for a signal show only when it is sent", () => {
	assert.equal(visibleFields(LOKI, ["logs"]).length, 3);
	assert.equal(visibleFields(LOKI, ["logs", "metrics"]).length, 4);
});

test("a required credential is missing unless a stored one is kept", () => {
	const visible = visibleFields(LOKI, ["logs"]);
	assert.deepEqual(missingFields(values(), visible, false), [
		{ key: "endpoint", message: "Enter the endpoint" },
	]);
	assert.deepEqual(missingFields(values(), visible, true), []);
	assert.equal(
		missingFields(values({ cleared: { endpoint: true } }), visible, true)
			.length,
		1,
	);
});

test("credentials are sent when typed, null when cleared, else left out", () => {
	const visible = visibleFields(LOKI, ["logs"]);
	const payload = telemetryPayload(
		values({
			fields: { endpoint: "https://loki", username: "u" },
			cleared: { apiKey: true },
		}),
		visible,
	);
	assert.deepEqual(payload, {
		name: "Loki",
		providerType: "loki",
		signals: ["logs"],
		enabled: true,
		endpoint: "https://loki",
		apiKey: null,
		extraConfig: { username: "u" },
	});
	assert.equal("endpoint" in telemetryPayload(values(), visible), false);
});

test("a test can't mix typed and stored credentials", () => {
	const visible = visibleFields(LOKI, ["logs"]);
	assert.deepEqual(credentialChanges(values(), visible, {}, true), {
		any: false,
		partial: false,
	});
	assert.deepEqual(
		credentialChanges(
			values({ fields: { endpoint: "https://x" } }),
			visible,
			{},
			true,
		),
		{ any: true, partial: true },
	);
	assert.deepEqual(
		credentialChanges(
			values({ fields: { endpoint: "https://x", apiKey: "k" } }),
			visible,
			{},
			true,
		),
		{ any: true, partial: false },
	);
});

test("a stored destination fills the form, and agents are named", () => {
	const filled = telemetryValues({
		name: "Loki",
		providerType: "loki",
		signals: ["logs", "metrics"],
		enabled: false,
		extraConfig: { username: "u" },
	});
	assert.equal(filled.signals, "logs,metrics");
	assert.deepEqual(filled.fields, { username: "u" });
	assert.equal(
		agentsUsingProvider(
			[
				{ name: "web-1", telemetryProviderIds: ["p1"] },
				{ name: "web-2", telemetryProviderIds: ["p2"] },
			],
			"p1",
		),
		"web-1",
	);
});
