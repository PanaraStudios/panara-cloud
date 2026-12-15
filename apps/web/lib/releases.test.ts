import assert from "node:assert/strict";
import { test } from "node:test";
import { parseChangelog } from "@panara-cloud/backend/changelog";
import { availableReleases, currentRelease, releaseLink } from "./releases.ts";

const releases = parseChangelog(`# Changelog

## Unreleased

### Added

- Pending.

## 0.1.11 - 2026-12-03

- Eleven.

## 0.1.10 - 2026-12-02

- Ten.
`);

test("the current release is the running version's own heading", () => {
	assert.equal(currentRelease(releases, "0.1.10", "0.1.11")?.version, "0.1.10");
	assert.equal(
		currentRelease(releases, "v0.1.11", "0.1.10")?.version,
		"0.1.11",
	);
	// Not reported yet: the version this build was made from.
	assert.equal(currentRelease(releases, null, "0.1.11")?.version, "0.1.11");
});

test("a build newer than every heading is the Unreleased section", () => {
	assert.equal(
		currentRelease(releases, "0.1.12", "0.1.12")?.title,
		"Unreleased",
	);
	// Older than the newest heading but without one of its own: none.
	assert.equal(currentRelease(releases, "0.1.10.5", "0.1.12"), null);
	assert.equal(currentRelease(releases, "0.1.9", "0.1.12"), null);
	assert.equal(currentRelease(releases, "canary", "0.1.12"), null);
	assert.equal(
		currentRelease(
			releases.filter((r) => r.version !== null),
			"0.1.12",
			"0.1.12",
		),
		null,
	);
});

test("release links go to the repository at the release's tag", () => {
	assert.equal(
		releaseLink("docs/install.md", "0.1.11"),
		"https://github.com/PanaraStudios/panara-cloud/blob/v0.1.11/docs/install.md",
	);
	assert.equal(
		releaseLink("#0110---2026-12-02", "0.1.11"),
		"https://github.com/PanaraStudios/panara-cloud/blob/v0.1.11/CHANGELOG.md#0110---2026-12-02",
	);
	assert.equal(
		releaseLink("docs/api.md", null),
		"https://github.com/PanaraStudios/panara-cloud/blob/main/docs/api.md",
	);
	assert.equal(
		releaseLink("https://docs.example.test/x", "0.1.11"),
		"https://docs.example.test/x",
	);
	assert.equal(releaseLink("javascript:alert(1)", "0.1.11"), undefined);
	assert.equal(releaseLink(undefined, "0.1.11"), undefined);
});

test("available releases are those after the running version, up to the latest", () => {
	const notes = `## 0.1.13 - 2026-12-20

- Thirteen.

## 0.1.12 - 2026-12-10

- Twelve.

## 0.1.11 - 2026-12-03

- Eleven.
`;
	const { releases: found, hasLatest } = availableReleases(
		notes,
		"0.1.11",
		"0.1.13",
	);
	assert.deepEqual(
		found.map((r) => r.version),
		["0.1.13", "0.1.12"],
	);
	assert.equal(hasLatest, true);
	const missing = availableReleases(
		"## 0.1.12 - 2026-12-10\n\n- Twelve.\n",
		"0.1.11",
		"0.1.13",
	);
	assert.deepEqual(
		missing.releases.map((r) => r.version),
		["0.1.12"],
	);
	assert.equal(missing.hasLatest, false);
	assert.deepEqual(availableReleases(null, "0.1.11", "0.1.13"), {
		releases: [],
		hasLatest: false,
	});
});
