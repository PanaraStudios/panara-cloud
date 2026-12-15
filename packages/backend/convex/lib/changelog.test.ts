import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	changelogUrl,
	limitNotes,
	MAX_NOTES_CHARS,
	parseChangelog,
	releaseNotesBetween,
	releaseUrl,
	visibleReleases,
} from "./changelog";

const CHANGELOG = `# Changelog

## Unreleased

## 0.1.12 - 2026-12-20

### Added

- **Newer.** A later release.

## 0.1.11 - 2026-12-10

### Fixed

- **Middle.** Between the two.

<script>alert(1)</script>

## 0.1.10 - 2026-12-02

### Improved

- **Current.** This one is installed.
`;

describe("changelog", () => {
	test("hides an empty Unreleased section and keeps a filled one", () => {
		expect(
			visibleReleases(CHANGELOG).map((release) => release.version),
		).toEqual(["0.1.12", "0.1.11", "0.1.10"]);
		const pending = CHANGELOG.replace(
			"## Unreleased\n\n",
			"## Unreleased\n\n### Added\n\n- Pending.\n\n",
		);
		expect(visibleReleases(pending)[0]).toMatchObject({
			version: null,
			title: "Unreleased",
		});
	});

	test("release notes are the versions after the current one, up to the latest", () => {
		const notes = releaseNotesBetween(CHANGELOG, "0.1.10", "0.1.12");
		expect(notes).toContain("## 0.1.12 - 2026-12-20");
		expect(notes).toContain("## 0.1.11 - 2026-12-10");
		expect(notes).not.toContain("0.1.10");
		expect(notes).not.toContain("Unreleased");
		expect(notes.indexOf("0.1.12")).toBeLessThan(notes.indexOf("0.1.11"));
		expect(releaseNotesBetween(CHANGELOG, "0.1.12", "0.1.12")).toBe("");
		expect(releaseNotesBetween(CHANGELOG, "0.1.10", "canary")).toBe("");
		expect(
			releaseNotesBetween("<script>alert(1)</script>", "0.1.10", "0.1.12"),
		).toBe("");
	});

	test("orders releases by version even when headings are out of order", () => {
		expect(
			visibleReleases("## 0.1.9\nOld\n## 0.1.11\nNew\n## 0.1.10\nMiddle").map(
				(r) => r.version,
			),
		).toEqual(["0.1.11", "0.1.10", "0.1.9"]);
	});

	test("notes are cut off past the stored limit", () => {
		const notes = limitNotes(`## 0.1.12\n\n${"a".repeat(MAX_NOTES_CHARS)}`);
		expect(notes.length).toBeLessThan(MAX_NOTES_CHARS + 80);
		expect(notes).toContain("releases page");
	});

	test("a pre-release heading is not read as its release", () => {
		const releases = parseChangelog(
			"## 0.1.14-rc.1 - 2026-12-01\nCandidate\n## 0.1.14 - 2026-12-05\nFinal\n## 0.1.13\nOlder\n",
		);
		expect(releases.map((r) => r.version)).toEqual(["0.1.14", "0.1.13"]);
		expect(releases[0]?.body).toContain("Final");
		expect(releases[0]?.body).not.toContain("Candidate");
		// Versions are unique, so they can key a list.
		const repeated = parseChangelog("## 0.1.14\nFirst\n## 0.1.14\nAgain\n");
		expect(repeated).toHaveLength(1);
		expect(repeated[0]?.body).toContain("First");
	});

	test("bracketed versions and dates in parentheses", () => {
		expect(
			parseChangelog(
				"## [0.1.11] - 2026-12-05\nA\n## v0.1.10 (2026-12-02)\nB\n## 0.1.9 - (2026-11-30)\nC\n## [Unreleased]\nD\n",
			).map(({ version, date, title }) => ({ version, date, title })),
		).toEqual([
			{ version: null, date: null, title: "Unreleased" },
			{ version: "0.1.11", date: "2026-12-05", title: "0.1.11" },
			{ version: "0.1.10", date: "2026-12-02", title: "v0.1.10" },
			{ version: "0.1.9", date: "2026-11-30", title: "0.1.9" },
		]);
	});

	test("a ## line inside a fenced code block is not a heading", () => {
		const releases = parseChangelog(
			[
				"## 0.1.11 - 2026-12-05",
				"",
				"```md",
				"## 0.1.99 - not a release",
				"```",
				"",
				"~~~",
				"## 0.1.98",
				"~~~",
				"After the blocks.",
				"## 0.1.10",
				"Older.",
			].join("\n"),
		);
		expect(releases.map((r) => r.version)).toEqual(["0.1.11", "0.1.10"]);
		expect(releases[0]?.body).toContain("## 0.1.99 - not a release");
		expect(releases[0]?.body).toContain("After the blocks.");
	});

	test("CRLF line endings", () => {
		const crlf = CHANGELOG.replace(/\n/g, "\r\n");
		expect(visibleReleases(crlf).map((r) => r.version)).toEqual([
			"0.1.12",
			"0.1.11",
			"0.1.10",
		]);
		expect(visibleReleases(crlf)[0]?.date).toBe("2026-12-20");
		expect(visibleReleases(crlf)[0]?.body).not.toContain("\r");
		expect(releaseNotesBetween(crlf, "0.1.10", "0.1.12")).toBe(
			releaseNotesBetween(CHANGELOG, "0.1.10", "0.1.12"),
		);
	});

	test("the changelog and release URLs take only a release version", () => {
		expect(changelogUrl("v0.1.11")).toBe(
			"https://raw.githubusercontent.com/PanaraStudios/panara-cloud/v0.1.11/CHANGELOG.md",
		);
		for (const bad of ["main", "../../evil", "0.1.11/../x", "canary", ""]) {
			expect(() => changelogUrl(bad)).toThrow(/Not a release version/);
		}
		expect(releaseUrl("0.1.11")).toBe(
			"https://github.com/PanaraStudios/panara-cloud/releases/tag/v0.1.11",
		);
		expect(releaseUrl("canary")).toBe(
			"https://github.com/PanaraStudios/panara-cloud/releases",
		);
	});

	// The repository's own changelog is what a running panel fetches for the
	// next release. Its light shape (a tagline, then "### Highlights", "###
	// Also new", "### Before you upgrade") is plain markdown to the parser:
	// every release keeps its whole body, tagline first.
	test("the repository's changelog parses, every release with its tagline", () => {
		const markdown = readFileSync(
			new URL("../../../../CHANGELOG.md", import.meta.url),
			"utf8",
		);
		const releases = visibleReleases(markdown);
		expect(releases.length).toBeGreaterThan(0);
		for (const release of releases) {
			expect(release.version).toMatch(/^\d+\.\d+\.\d+$/);
			expect(release.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			const [tagline] = release.body.trim().split("\n");
			expect(tagline).not.toMatch(/^(#|-)/);
			expect(release.body).toContain("### Highlights");
		}
		// What a panel on any earlier version is shown for the newest release.
		const [newest] = releases;
		const notes = releaseNotesBetween(markdown, "0.0.1", newest.version ?? "");
		expect(notes.startsWith(`## ${newest.version} - ${newest.date}\n\n`)).toBe(
			true,
		);
		expect(notes).toContain("### Highlights");
	});
});
