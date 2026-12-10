import assert from "node:assert/strict";
import { test } from "node:test";
import { cronHint, cronLabel, cronPreset } from "./cron.ts";

test("cronPreset: a known expression is its preset, anything else custom", () => {
	assert.equal(cronPreset(""), "");
	assert.equal(cronPreset("0 0 * * *"), "0 0 * * *");
	assert.equal(cronPreset(" */15 * * * * "), "*/15 * * * *");
	assert.equal(cronPreset("0 3 * * *"), "custom");
});

test("cronLabel: daily and weekly shapes in words", () => {
	assert.equal(cronLabel("0 3 * * *"), "Daily at 03:00");
	assert.equal(cronLabel("30 4 * * 1"), "Weekly · Monday 04:30");
	assert.equal(cronLabel("@hourly"), "Hourly");
	assert.equal(cronLabel("*/5 * * * *"), "Custom schedule");
});

test("cronHint: when it runs, or how to write one", () => {
	assert.equal(cronHint("0 0 * * 0"), "Runs every Sunday at midnight.");
	assert.equal(cronHint("0 3 * * *"), "Runs daily at 03:00.");
	assert.equal(cronHint(""), "Cron format: minute hour day month weekday.");
	assert.equal(
		cronHint("*/5 * * * *"),
		"Cron format: minute hour day month weekday.",
	);
});
