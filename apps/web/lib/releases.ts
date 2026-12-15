import {
	compareSemver,
	parseChangelog,
	parseSemver,
	type Release,
} from "@panara-cloud/backend/changelog";

const normalize = (version: string) => version.trim().replace(/^v/, "");

// The entry for the running version: its exact heading, or the Unreleased
// section when this build is newer than every release heading (the version
// was bumped before the heading was written).
export const currentRelease = (
	releases: Release[],
	running: string | null,
	bundled: string,
): Release | null => {
	const version = normalize(running ?? bundled);
	const exact = releases.find((release) => release.version === version);
	if (exact) return exact;
	if (!parseSemver(version)) return null;
	const ahead = releases.every(
		(release) =>
			release.version === null ||
			!parseSemver(release.version) ||
			compareSemver(version, release.version) > 0,
	);
	if (!ahead) return null;
	return releases.find((release) => release.version === null) ?? null;
};

// Links in release notes point at the repository at that release's tag
// (main for Unreleased); an in-page anchor goes to its CHANGELOG.md.
export const releaseLink = (
	href: string | undefined,
	version: string | null | undefined,
) => {
	if (!href) return undefined;
	const ref =
		version && parseSemver(version) ? `v${normalize(version)}` : "main";
	try {
		const url = new URL(
			href,
			`https://github.com/PanaraStudios/panara-cloud/blob/${ref}/${href.startsWith("#") ? "CHANGELOG.md" : ""}`,
		);
		return url.protocol === "https:" || url.protocol === "http:"
			? url.href
			: undefined;
	} catch {
		return undefined;
	}
};

// The fetched notes of an available update, as entries newer than the
// running version up to the latest one, newest first. `hasLatest` is false
// when the changelog at the latest tag has no section for it.
export const availableReleases = (
	notes: string | null,
	running: string | null,
	latest: string,
): { releases: Release[]; hasLatest: boolean } => {
	const releases = parseChangelog(notes ?? "").filter(
		(release): release is Release & { version: string } =>
			release.version !== null &&
			compareSemver(release.version, latest) <= 0 &&
			(!running ||
				!parseSemver(running) ||
				compareSemver(release.version, running) > 0),
	);
	return {
		releases,
		hasLatest: releases.some(
			(release) => release.version === normalize(latest),
		),
	};
};
