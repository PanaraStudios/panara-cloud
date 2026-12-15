import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type DeploymentFactInput,
	deploymentFacts,
} from "./deployment-facts.ts";

const NOW = Date.UTC(2026, 11, 10, 12);
const HOUR = 3600_000;

const base: DeploymentFactInput = {
	status: "succeeded",
	trigger: "Manual",
	createdAt: NOW - 2 * HOUR - 5000,
	startedAt: NOW - 2 * HOUR,
	duration: "22m 5s",
	builder: "Docker Compose",
	server: "Panara Cloud host",
	now: NOW,
	formatTime: (time) => new Date(time).toISOString(),
};

const keys = (input: DeploymentFactInput) =>
	deploymentFacts(input).map((fact) => fact.key);
const text = (input: DeploymentFactInput, key: string) =>
	deploymentFacts(input).find((fact) => fact.key === key)?.text;

test("a finished compose deployment: each fact once, in reading order", () => {
	const facts = deploymentFacts(base);
	assert.deepEqual(
		facts.map((fact) => fact.key),
		["trigger", "when", "duration", "builder", "server"],
	);
	assert.equal(facts.filter((fact) => fact.text.includes("22m 5s")).length, 1);
	assert.equal(text(base, "duration"), "took 22m 5s");
});

test("when is relative, with the exact start time on hover", () => {
	const when = deploymentFacts(base).find((fact) => fact.key === "when");
	assert.equal(when?.title, new Date(NOW - 2 * HOUR).toISOString());
	assert.match(when?.text ?? "", /2 hours ago/);
	// Not started yet: the time it was created.
	const queued = deploymentFacts({
		...base,
		status: "queued",
		startedAt: undefined,
		duration: null,
	});
	assert.equal(
		queued.find((fact) => fact.key === "when")?.title,
		new Date(base.createdAt).toISOString(),
	);
	assert.equal(
		queued.some((fact) => fact.key === "duration"),
		false,
	);
});

test("the duration says how the deployment ended", () => {
	assert.equal(
		text({ ...base, status: "failed", duration: "48s" }, "duration"),
		"failed after 48s",
	);
	assert.equal(
		text({ ...base, status: "cancelled", duration: "3s" }, "duration"),
		"cancelled after 3s",
	);
	assert.equal(
		text({ ...base, status: "running", duration: "40s" }, "duration"),
		"running for 40s",
	);
	assert.equal(
		text({ ...base, lateCancel: true }, "duration"),
		"took 22m 5s · cancel arrived too late",
	);
});

test("a git deployment shows its commit, then the branch", () => {
	const input = {
		...base,
		trigger: "Push",
		builder: "Nixpacks",
		commit: { sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" },
		branch: "main",
		description: "ignored when there is a commit",
	};
	assert.deepEqual(keys(input), [
		"trigger",
		"when",
		"duration",
		"builder",
		"server",
		"commit",
		"branch",
	]);
	const commit = deploymentFacts(input).find((fact) => fact.key === "commit");
	assert.equal(commit?.text, "a1b2c3d");
	assert.equal(commit?.copy, input.commit.sha);
	assert.equal(commit?.mono, true);
});

test("no branch without a commit", () => {
	assert.equal(keys({ ...base, branch: "main" }).includes("branch"), false);
});

test("an image deployment shows the image, and details only when they differ", () => {
	const image = "registry.example.test/shop/web:1.4.2";
	assert.deepEqual(keys({ ...base, imageRef: image, description: image }), [
		"trigger",
		"when",
		"duration",
		"builder",
		"server",
		"image",
	]);
	assert.equal(
		keys({ ...base, description: "Restored from backup" }).at(-1),
		"details",
	);
});

test("no builder fact when the builder is unknown", () => {
	assert.equal(keys({ ...base, builder: null }).includes("builder"), false);
});
