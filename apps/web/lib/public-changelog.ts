import { parseSemver } from "@panara-cloud/backend/changelog";

// The changelog is published on the product site; the panel links to it
// and never fetches it.
export const PUBLIC_CHANGELOG_URL = "https://cloud.panara.studio";

// One release on that page: "0.1.12" is "#v0-1-12". Anything that is not
// an x.y.z version links to the page itself.
export const publicChangelogLink = (version?: string | null) => {
	const parsed = version ? parseSemver(version) : null;
	return parsed
		? `${PUBLIC_CHANGELOG_URL}/#v${parsed.join("-")}`
		: PUBLIC_CHANGELOG_URL;
};
