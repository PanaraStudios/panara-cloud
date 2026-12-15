import {
	changelogUrl,
	compareSemver,
	limitNotes,
	MAX_CHANGELOG_CHARS,
	parseSemver,
	releaseNotesBetween,
} from "@panara-cloud/backend/changelog";
import { boundedFetch } from "../lib/boundedFetch";

const REQUEST_TIMEOUT_MS = 15_000;

// The public changelog at the release tag. A failed or slow fetch, a
// redirect off GitHub, or a body over the cap leaves the version check
// itself intact: the panel still shows the version and a link to the
// releases page. `deadline` is the whole update check's.
export const fetchReleaseNotes = async (
	current: string,
	latest: string,
	fetchFn: typeof fetch = fetch,
	deadline?: AbortSignal,
): Promise<string | null> => {
	if (
		!parseSemver(current) ||
		!parseSemver(latest) ||
		compareSemver(latest, current) <= 0
	) {
		return null;
	}
	const url = changelogUrl(latest);
	const http = boundedFetch(fetchFn, {
		timeoutMs: REQUEST_TIMEOUT_MS,
		maxBytes: MAX_CHANGELOG_CHARS,
		deadline,
	});
	let text: string;
	try {
		const response = await http(url, {
			headers: { Accept: "text/plain, text/markdown" },
			redirect: "error",
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			return null;
		}
		if (new URL(response.url || url).hostname !== "raw.githubusercontent.com") {
			await response.body?.cancel().catch(() => {});
			return null;
		}
		text = await response.text();
	} catch {
		return null;
	}
	const notes = limitNotes(releaseNotesBetween(text, current, latest));
	return notes || null;
};
