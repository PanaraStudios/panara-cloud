import assert from "node:assert/strict";
import { test } from "node:test";
import {
	deploymentLogStart,
	firstErrorIndex,
	initialView,
} from "./log-start.ts";
import { displayOrder } from "./viewer-order.ts";

const entry = (level: string | null) => ({ kind: "entry", level });
const section = { kind: "section", level: null };

test("a running deployment follows; a finished one opens at its end or first error", () => {
	assert.equal(deploymentLogStart("running"), "follow");
	assert.equal(deploymentLogStart("queued"), "follow");
	assert.equal(deploymentLogStart("succeeded"), "end");
	assert.equal(deploymentLogStart("cancelled"), "end");
	assert.equal(deploymentLogStart("failed"), "first-error");
});

test("the first error is the first entry logged as one", () => {
	assert.equal(firstErrorIndex([]), -1);
	assert.equal(firstErrorIndex([entry(null), entry("warn")]), -1);
	assert.equal(
		firstErrorIndex([section, entry("info"), entry("error"), entry("error")]),
		2,
	);
});

test("nothing is selected and no panel is open when a log opens", () => {
	for (const start of ["follow", "end"] as const) {
		const view = initialView({
			start,
			count: 100,
			pick: 40,
			toDisplay: (index) => index,
		});
		assert.equal(view.cursor, null);
		assert.equal(view.open, false);
	}
});

test("a following log is left to follow", () => {
	assert.deepEqual(
		initialView({ start: "follow", count: 10, pick: -1, toDisplay: (i) => i }),
		{ cursor: null, scrollTo: null, open: false },
	);
});

test("a finished log opens at its newest line", () => {
	assert.deepEqual(
		initialView({ start: "end", count: 10, pick: -1, toDisplay: (i) => i }),
		{ cursor: null, scrollTo: "end", open: false },
	);
});

test("a failed log opens on its first error, highlighted, panel closed", () => {
	// Newest first: the row kept 2nd of 10 is shown 8th from the top.
	const order = displayOrder(10, "newest");
	assert.deepEqual(
		initialView({
			start: "first-error",
			count: 10,
			pick: 2,
			toDisplay: order.toDisplay,
		}),
		{ cursor: 2, scrollTo: 7, open: false },
	);
	// Oldest first: shown where it is kept.
	assert.deepEqual(
		initialView({
			start: "first-error",
			count: 10,
			pick: 2,
			toDisplay: displayOrder(10, "oldest").toDisplay,
		}),
		{ cursor: 2, scrollTo: 2, open: false },
	);
});

test("a failed log with no error line opens at its end", () => {
	assert.deepEqual(
		initialView({
			start: "first-error",
			count: 10,
			pick: -1,
			toDisplay: (i) => i,
		}),
		{ cursor: null, scrollTo: "end", open: false },
	);
});

test("an empty log has nowhere to go yet", () => {
	assert.deepEqual(
		initialView({ start: "end", count: 0, pick: -1, toDisplay: (i) => i }),
		{ cursor: null, scrollTo: null, open: false },
	);
});
