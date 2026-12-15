import assert from "node:assert/strict";
import { test } from "node:test";
import {
	apiKeyDefaults,
	apiKeyFields,
	apiKeySchema,
	apiKeySummary,
	hasLimits,
} from "./api-key-form.ts";

const issues = (values: object) => {
	const result = apiKeySchema.safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

const named = { ...apiKeyDefaults("org1"), name: "CI deploys" };

test("only the name is required", () => {
	assert.deepEqual(Object.keys(issues(apiKeyDefaults("org1"))), ["name"]);
	assert.deepEqual(issues(named), {});
	assert.ok(issues({ ...named, name: "x".repeat(33) }).name);
	assert.ok(issues({ ...named, prefix: "has space" }).prefix);
});

test("a rate limit needs its window and a positive maximum", () => {
	const found = issues({ ...named, rateLimitEnabled: true });
	assert.deepEqual(Object.keys(found).sort(), [
		"rateLimitMax",
		"rateLimitTimeWindow",
	]);
	assert.ok(
		issues({
			...named,
			rateLimitEnabled: true,
			rateLimitTimeWindow: "60000",
			rateLimitMax: "0",
		}).rateLimitMax,
	);
});

test("a refill needs both halves and a total", () => {
	assert.ok(issues({ ...named, refillAmount: "100" }).refillInterval);
	assert.ok(issues({ ...named, refillInterval: "3600000" }).refillAmount);
	assert.ok(
		issues({ ...named, refillAmount: "100", refillInterval: "3600000" })
			.remaining,
	);
	assert.deepEqual(
		issues({
			...named,
			remaining: "1000",
			refillAmount: "100",
			refillInterval: "3600000",
		}),
		{},
	);
});

test("what create receives", () => {
	assert.deepEqual(apiKeyFields({ ...named, name: " CI " }, 1000), {
		name: "CI",
		organizationId: "org1",
		expiresAt: undefined,
		prefix: undefined,
		rateLimit: undefined,
		requestLimit: undefined,
		sandbox: undefined,
	});
	assert.deepEqual(
		apiKeyFields(
			{
				...named,
				prefix: "ci",
				expiresIn: "86400",
				rateLimitEnabled: true,
				rateLimitTimeWindow: "60000",
				rateLimitMax: "100",
				remaining: "1000",
				refillAmount: "100",
				refillInterval: "3600000",
				sandbox: true,
			},
			1000,
		),
		{
			name: "CI deploys",
			organizationId: "org1",
			expiresAt: 1000 + 86400 * 1000,
			prefix: "ci",
			rateLimit: { timeWindowMs: 60000, max: 100 },
			requestLimit: {
				remaining: 1000,
				refillAmount: 100,
				refillIntervalMs: 3600000,
			},
			sandbox: true,
		},
	);
});

test("a rate limit switched off is not sent", () => {
	const fields = apiKeyFields(
		{ ...named, rateLimitTimeWindow: "60000", rateLimitMax: "100" },
		0,
	);
	assert.equal(fields.rateLimit, undefined);
});

test("the summary and whether limits are set", () => {
	assert.equal(apiKeySummary(named, 0), "Never expires · No rate limit");
	assert.equal(hasLimits(named), false);
	assert.equal(hasLimits({ ...named, remaining: "5" }), true);
});
