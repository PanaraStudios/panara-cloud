import assert from "node:assert/strict";
import { test } from "node:test";
import { SAVED_SECRET, sentSecret, shownSecret } from "./saved-secret.ts";

test("a saved secret shows empty and is sent back as the mask", () => {
	assert.equal(shownSecret(SAVED_SECRET), "");
	assert.equal(shownSecret(undefined), "");
	assert.equal(shownSecret("typed"), "typed");
	assert.equal(sentSecret("", true), SAVED_SECRET);
	assert.equal(sentSecret("", false), "");
	assert.equal(sentSecret("new", true), "new");
});
