import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type SandboxFormValues,
	sandboxDefaults,
	sandboxInput,
	sandboxSchema,
	sandboxTimeoutMinutes,
	sandboxTimeoutMs,
	sandboxTimeoutSchema,
} from "./sandbox-form.ts";

const issues = (values: Partial<SandboxFormValues>) => {
	const result = sandboxSchema.safeParse({
		...sandboxDefaults(undefined),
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

test("the defaults are a valid Python sandbox", () => {
	assert.deepEqual(issues({}), {});
});

test("a custom image needs its name", () => {
	assert.equal(
		issues({ source: "image" }).image,
		"Enter an image, such as alpine:3.20",
	);
	assert.deepEqual(issues({ source: "image", image: "alpine:3.20" }), {});
});

test("limits stay in range", () => {
	assert.ok(issues({ cpu: "0" }).cpu);
	assert.ok(issues({ memoryMb: "100.5" }).memoryMb);
	assert.ok(issues({ timeoutMinutes: "2000" }).timeoutMinutes);
	assert.ok(issues({ runtime: "-bad" }).runtime);
});

test("what is sent: numbers parsed, empty values left out, the timeout in ms", () => {
	assert.deepEqual(
		sandboxInput({
			...sandboxDefaults("srv1"),
			cpu: "0.5",
			timeoutMinutes: "2.5",
			envVars: "  ",
		}),
		{
			name: undefined,
			template: "python",
			image: undefined,
			serverId: "srv1",
			cpu: 0.5,
			memoryMb: 512,
			timeoutMs: 150_000,
			networkMode: "isolated",
			envVars: undefined,
			runtime: undefined,
		},
	);
	assert.equal(sandboxInput(sandboxDefaults(undefined)).serverId, undefined);
});

test("the idle timeout dialog shows whole minutes and sends milliseconds", () => {
	assert.equal(sandboxTimeoutMinutes(300_000), "5");
	assert.equal(sandboxTimeoutMinutes(10_000), "1");
	assert.equal(sandboxTimeoutMs("1.5"), 90_000);
	assert.equal(sandboxTimeoutSchema.safeParse({ minutes: "0" }).success, false);
	assert.equal(sandboxTimeoutSchema.safeParse({ minutes: "30" }).success, true);
});
