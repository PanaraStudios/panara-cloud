import assert from "node:assert/strict";
import { test } from "node:test";
import { isSeason, seasonOn } from "./seasons.ts";

const on = (year: number, month: number, day: number) =>
	seasonOn(new Date(year, month - 1, day, 12));

test("an ordinary day has no theme", () => {
	assert.equal(on(2027, 6, 15), null);
	assert.equal(on(2027, 3, 22), null);
	assert.equal(on(2026, 10, 31), null);
});

test("Christmas is the whole of December", () => {
	assert.equal(on(2026, 11, 30), null);
	assert.equal(on(2026, 12, 1), "christmas");
	assert.equal(on(2026, 12, 8), "christmas");
	assert.equal(on(2026, 12, 25), "christmas");
	assert.equal(on(2026, 12, 31), "christmas");
	assert.equal(on(2027, 1, 1), null);
});

test("isSeason accepts only the known names", () => {
	assert.equal(isSeason("christmas"), true);
	assert.equal(isSeason("halloween"), false);
	assert.equal(isSeason("new-year"), false);
	assert.equal(isSeason(null), false);
});
