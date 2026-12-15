import assert from "node:assert/strict";
import { test } from "node:test";
import { ConvexError } from "convex/values";
import {
	ACCOUNT_STEP_UP,
	finishStepUp,
	requestStepUp,
	retryAfterStepUp,
	STEP_UP_REQUIRED,
	stepUpFetch,
	subscribeStepUp,
} from "./auth/step-up.ts";

const refusal = (organizationId: string) =>
	new ConvexError({
		code: STEP_UP_REQUIRED,
		organizationId,
		message: "Confirm it's you",
	});

// Answers every step-up request the way the dialog would.
const answerWith = (confirmed: boolean) => {
	const seen: string[] = [];
	const stop = subscribeStepUp((request) => {
		if (!request) return;
		seen.push(request.scope);
		queueMicrotask(() => finishStepUp(confirmed));
	});
	return { seen, stop };
};

test("a refused mutation runs again once the identity is confirmed", async () => {
	let calls = 0;
	const client = retryAfterStepUp({
		mutation: async (..._args: never[]) => {
			calls++;
			if (calls === 1) throw refusal("org1");
			return "done";
		},
		action: async (..._args: never[]) => "action",
	});
	const { seen, stop } = answerWith(true);
	assert.equal(await client.mutation(), "done");
	assert.equal(calls, 2);
	assert.deepEqual(seen, ["org1"]);
	stop();
});

test("a dismissed dialog rethrows the refusal and runs nothing again", async () => {
	let calls = 0;
	const client = retryAfterStepUp({
		mutation: async (..._args: never[]) => "mutation",
		action: async (..._args: never[]) => {
			calls++;
			throw refusal("org1");
		},
	});
	const { stop } = answerWith(false);
	await assert.rejects(
		client.action(),
		(error) => error instanceof ConvexError,
	);
	assert.equal(calls, 1);
	stop();
});

test("other errors pass straight through", async () => {
	const client = retryAfterStepUp({
		mutation: async (..._args: never[]) => {
			throw new ConvexError("Project not found");
		},
		action: async (..._args: never[]) => "action",
	});
	const { seen, stop } = answerWith(true);
	await assert.rejects(client.mutation(), /Project not found/);
	assert.deepEqual(seen, []);
	stop();
});

test("concurrent requests for one organization share a dialog", async () => {
	const { seen, stop } = answerWith(true);
	const [a, b] = await Promise.all([
		requestStepUp("org1"),
		requestStepUp("org1"),
	]);
	assert.equal(a, true);
	assert.equal(b, true);
	assert.deepEqual(seen, ["org1"]);
	stop();
});

const json = (status: number, body: object) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

test("auth requests: refused organization changes and stale account changes retry after a step-up", async () => {
	const { seen, stop } = answerWith(true);
	const sent: string[] = [];
	let first = true;
	const fetch = stepUpFetch(async (input) => {
		sent.push(String(input));
		if (first) {
			first = false;
			return String(input).endsWith("/organization/remove-member")
				? json(403, { code: STEP_UP_REQUIRED, organizationId: "org9" })
				: json(403, { code: "SESSION_NOT_FRESH" });
		}
		return json(200, { ok: true });
	});
	const removed = await fetch("/api/auth/organization/remove-member", {
		method: "POST",
		body: "{}",
	});
	assert.equal(removed.status, 200);
	first = true;
	const changed = await fetch("/api/auth/change-email", {
		method: "POST",
		body: "{}",
	});
	assert.equal(changed.status, 200);
	assert.deepEqual(seen, ["org9", ACCOUNT_STEP_UP]);
	assert.equal(sent.length, 4);
	stop();
});

test("a stale session elsewhere is not something a step-up fixes", async () => {
	const { seen, stop } = answerWith(true);
	const fetch = stepUpFetch(async () =>
		json(403, { code: "SESSION_NOT_FRESH" }),
	);
	const response = await fetch("/api/auth/update-user", {
		method: "POST",
		body: "{}",
	});
	assert.equal(response.status, 403);
	assert.deepEqual(seen, []);
	stop();
});
