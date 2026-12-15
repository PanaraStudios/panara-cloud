import assert from "node:assert/strict";
import { test } from "node:test";
import {
	PUBLIC_CHANGELOG_URL,
	publicChangelogLink,
} from "./public-changelog.ts";

test("a release links to its anchor on the public changelog", () => {
	assert.equal(
		publicChangelogLink("0.1.12"),
		"https://cloud.panara.studio/#v0-1-12",
	);
	assert.equal(
		publicChangelogLink("v0.1.12"),
		"https://cloud.panara.studio/#v0-1-12",
	);
	assert.equal(
		publicChangelogLink(" 10.20.3 "),
		"https://cloud.panara.studio/#v10-20-3",
	);
});

test("anything but a release version links to the page", () => {
	assert.equal(publicChangelogLink(null), PUBLIC_CHANGELOG_URL);
	assert.equal(publicChangelogLink(undefined), PUBLIC_CHANGELOG_URL);
	assert.equal(publicChangelogLink("latest"), PUBLIC_CHANGELOG_URL);
	assert.equal(publicChangelogLink("0.1.14-rc.1"), PUBLIC_CHANGELOG_URL);
	assert.equal(publicChangelogLink("0.1.12#x"), PUBLIC_CHANGELOG_URL);
});
