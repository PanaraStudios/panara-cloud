import assert from "node:assert/strict";
import { test } from "node:test";
import { validateAndFormatYAML } from "./yaml-format.ts";

test("valid YAML is re-indented; invalid YAML keeps its text and says why", () => {
	const ok = validateAndFormatYAML("http:\n  routers: {}\n");
	assert.equal(ok.valid, true);
	assert.equal(ok.formattedYaml, "http:\n    routers: {}\n");
	const bad = validateAndFormatYAML("a: [");
	assert.equal(bad.valid, false);
	assert.equal(bad.formattedYaml, "a: [");
	assert.ok(bad.error);
});
