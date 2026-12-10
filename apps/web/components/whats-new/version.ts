import { version } from "../../../../package.json";

// The version this build of the panel was made from. Its own module, so the
// sidebar that shows it does not pull the bundled changelog (bundled.ts,
// only the What's new page loads it) into the dashboard's first chunk.
export const BUNDLED_VERSION = version;
