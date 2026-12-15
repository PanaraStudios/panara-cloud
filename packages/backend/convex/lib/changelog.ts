export type Release = {
	version: string | null;
	date: string | null;
	title: string;
	body: string;
};

export const MAX_CHANGELOG_CHARS = 512_000;
export const MAX_NOTES_CHARS = 48_000;

export const RELEASES_URL =
	"https://github.com/PanaraStudios/panara-cloud/releases";

export const parseSemver = (tag: string): [number, number, number] | null => {
	const match = tag.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

export const compareSemver = (a: string, b: string): number => {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	if (!pa || !pb) return 0;
	for (let i = 0; i < 3; i++) {
		const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (diff !== 0) return Math.sign(diff);
	}
	return 0;
};

// Only an x.y.z version (with or without "v") makes a URL: anything else
// could point the fetch at another path of the repository.
export const changelogUrl = (version: string) => {
	const parsed = parseSemver(version);
	if (!parsed) throw new Error(`Not a release version: "${version}"`);
	return `https://raw.githubusercontent.com/PanaraStudios/panara-cloud/v${parsed.join(".")}/CHANGELOG.md`;
};

export const releaseUrl = (version: string) => {
	const parsed = parseSemver(version);
	return parsed ? `${RELEASES_URL}/tag/v${parsed.join(".")}` : RELEASES_URL;
};

// "## 0.1.11 - 2026-12-03", "## [0.1.11] - 2026-12-03", "## v0.1.11
// (2026-12-03)". The version must end at a space or the line's end, so
// "0.1.14-rc.1" is not read as 0.1.14.
const HEADING =
	/^\[?(v?(\d+\.\d+\.\d+))\]?(?=\s|$)\s*(?:[-–—]\s*\(?(\d{4}-\d{2}-\d{2})\)?|\((\d{4}-\d{2}-\d{2})\))?/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

// Splits at "## " headings, except inside fenced code blocks.
const sections = (markdown: string): string[] => {
	const parts: string[][] = [];
	let fence: string | null = null;
	for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
		const marker = line.match(FENCE)?.[1];
		if (marker) {
			if (!fence) fence = marker;
			else if (marker[0] === fence[0] && marker.length >= fence.length) {
				fence = null;
			}
		}
		if (!fence && !marker && line.startsWith("## ")) {
			parts.push([line.slice(3)]);
		} else {
			parts.at(-1)?.push(line);
		}
	}
	return parts.map((lines) => lines.join("\n"));
};

export const parseChangelog = (markdown: string): Release[] => {
	const releases: Release[] = [];
	const seen = new Set<string>();
	for (const part of sections(markdown)) {
		const breakAt = part.indexOf("\n");
		const heading = (breakAt === -1 ? part : part.slice(0, breakAt)).trim();
		const body = breakAt === -1 ? "" : part.slice(breakAt + 1);
		if (/^\[?unreleased\b/i.test(heading)) {
			if (seen.has("unreleased")) continue;
			seen.add("unreleased");
			releases.push({
				version: null,
				date: null,
				title: "Unreleased",
				body,
			});
			continue;
		}
		// Pre-releases ("0.1.14-rc.1") don't match and are left out; a
		// repeated version keeps its first section.
		const match = heading.match(HEADING);
		const version = match?.[2];
		if (!version || seen.has(version)) continue;
		seen.add(version);
		releases.push({
			version,
			date: match[3] ?? match[4] ?? null,
			title: match[1] ?? version,
			body,
		});
	}
	return releases.sort((a, b) => {
		if (a.version === null) return -1;
		if (b.version === null) return 1;
		return compareSemver(b.version, a.version);
	});
};

export const isEmptyRelease = (release: { body: string }) =>
	release.body.replace(/<!--[\s\S]*?-->/g, "").trim() === "";

// Unreleased is omitted while it has nothing under it, which is how a
// release commit leaves the file.
export const visibleReleases = (markdown: string): Release[] =>
	parseChangelog(markdown).filter(
		(release) => release.version !== null || !isEmptyRelease(release),
	);

const headingOf = (release: Release) => {
	if (!release.version) return "## Unreleased";
	return release.date
		? `## ${release.version} - ${release.date}`
		: `## ${release.version}`;
};

export const releaseNotesBetween = (
	markdown: string,
	current: string,
	latest: string,
): string => {
	if (
		!parseSemver(current) ||
		!parseSemver(latest) ||
		compareSemver(latest, current) <= 0
	) {
		return "";
	}
	const releases = parseChangelog(markdown).filter(
		(release) =>
			release.version !== null &&
			compareSemver(release.version, current) > 0 &&
			compareSemver(release.version, latest) <= 0,
	);
	return releases
		.map((release) => `${headingOf(release)}\n${release.body.trimEnd()}`)
		.join("\n\n")
		.trim();
};

export const limitNotes = (notes: string) => {
	const text = notes.trim();
	if (text.length <= MAX_NOTES_CHARS) return text;
	const cut = text.slice(0, MAX_NOTES_CHARS);
	const line = cut.lastIndexOf("\n");
	const head = (line > 1_000 ? cut.slice(0, line) : cut).trimEnd();
	return `${head}\n\nThe rest of the release notes is on the releases page.`;
};
