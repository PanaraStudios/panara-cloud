// Shared by the backend (file listings) and the agent (file names and
// retention), so keep this file free of Convex imports.

// The timestamp every backup file name carries: 2026-01-15T09-00-00-123Z.
export const BACKUP_TIMESTAMP_GLOB =
	"[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9]Z";

// Several schedules can write to the same folder (same owner and prefix), so
// each file name ends with a tag of its schedule. Lowercase base36 never ends
// in the timestamp's "Z", so a tagged name can't be mistaken for an untagged
// one, and a custom name can't spell another schedule's tag.
export const backupFileTag = (backupId: string) => {
	let hash = 0x811c9dc5;
	for (let i = 0; i < backupId.length; i++) {
		hash ^= backupId.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36).padStart(7, "0");
};

// An rclone --include matching one schedule's files: the ones tagged as its
// own and, with `untagged`, the ones of its name written before names carried
// a tag. Those say nothing of which schedule wrote them, so they are only
// listed (`untagged: true` for the file list), never counted by retention.
export const backupFilesInclude = (input: {
	tag: string;
	customName?: string;
	extension: string;
	untagged: boolean;
}) =>
	input.untagged
		? `{*-${input.tag},${input.customName ? `${input.customName}-` : ""}${BACKUP_TIMESTAMP_GLOB}}${input.extension}`
		: `*-${input.tag}${input.extension}`;

export const volumeFilesInclude = (input: {
	tag: string;
	volumeName: string;
	untagged: boolean;
}) =>
	input.untagged
		? `{*-${input.tag},${input.volumeName}-${BACKUP_TIMESTAMP_GLOB}}.tar`
		: `*-${input.tag}.tar`;
