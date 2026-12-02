import { visibleReleases } from "@panara-cloud/backend/changelog";
import changelog from "../../../../CHANGELOG.md?raw";

// The changelog this build was made from. Imported by the What's new page
// alone, whose chunk loads on first visit.
export const bundledReleases = () => visibleReleases(changelog);
