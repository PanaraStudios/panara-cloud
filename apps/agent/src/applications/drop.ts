import { posix } from "node:path";
import AdmZip from "adm-zip";
import type { Host } from "../host/types";
import { quote } from "../lib/shell";
import type { BuildLog } from "./process";

export type DropEntry =
	| { type: "dir"; path: string }
	| { type: "file"; path: string; data: Buffer };

const fileType = (entry: AdmZip.IZipEntry) =>
	(entry.header.attr >> 16) & 0o170000;

const DANGEROUS = new Set([
	0o120000, // symlink
	0o060000, // block device
	0o020000, // char device
	0o010000, // fifo
]);

// The whole drop is inflated and base64-encoded in the shared agent's memory
// (V8 strings top out near 512M characters), so a zip bomb must be refused
// before anything is inflated.
export const MAX_DROP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_DROP_ENTRIES = 20_000;
// PATH_MAX on Linux: a longer path could not be extracted anyway.
const MAX_DROP_PATH_BYTES = 4096;
const MAX_DROP_PATH_DEPTH = 64;

const tooLarge = () =>
	new Error(
		`The zip is too large once extracted (limit ${MAX_DROP_UNCOMPRESSED_BYTES / 1024 / 1024} MB)`,
	);

const unreadable = () =>
	new Error(
		"The file is not a readable zip archive. Create the zip again and upload it.",
	);

const uint64 = (zip: Buffer, at: number) => {
	const value = zip.readUInt32LE(at + 4) * 0x100000000 + zip.readUInt32LE(at);
	if (value > Number.MAX_SAFE_INTEGER) throw unreadable();
	return value;
};

// Where adm-zip 0.6 finds the central directory and how many records it reads
// there. This is the search of readMainHeader in its zipFile.js, step for
// step: a different search could bound records adm-zip never parses.
const centralDirectory = (zip: Buffer) => {
	const last = zip.length - 22;
	const first = Math.max(0, last - 0xffff);
	let stop = first;
	let end = -1;
	let zip64 = false;
	for (let at = last; at >= stop; at--) {
		if (zip[at] !== 0x50) continue;
		const signature = zip.readUInt32LE(at);
		if (signature === 0x06054b50) {
			end = at;
			stop = at - 20;
		} else if (signature === 0x07064b50) {
			stop = first;
		} else if (signature === 0x06064b50) {
			end = at;
			zip64 = true;
			break;
		}
	}
	if (end === -1) throw unreadable();
	if (!zip64) {
		return {
			count: zip.readUInt16LE(end + 8),
			offset: zip.readUInt32LE(end + 16),
		};
	}
	if (uint64(zip, end + 4) + 12 < 56 || end + 56 > zip.length) {
		throw unreadable();
	}
	return { count: uint64(zip, end + 24), offset: uint64(zip, end + 48) };
};

// adm-zip builds an object for every central directory record, and for every
// parent folder of every name, as soon as the entries are asked for. The
// records are bounded here first, on the raw bytes, so that work stays small
// whatever the upload declares.
const assertBoundedListing = (zip: Buffer) => {
	const { count, offset } = centralDirectory(zip);
	if (count > MAX_DROP_ENTRIES) {
		throw new Error(
			`The zip has too many entries (${count}, limit ${MAX_DROP_ENTRIES})`,
		);
	}
	const folders = new Map<string, number>();
	let at = offset;
	for (let record = 0; record < count; record++) {
		if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) {
			throw unreadable();
		}
		const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
		if (nameEnd > zip.length) throw unreadable();
		if (nameEnd - at - 46 > MAX_DROP_PATH_BYTES) {
			throw new Error(
				`The zip has a path longer than ${MAX_DROP_PATH_BYTES} bytes. Shorten it and upload again.`,
			);
		}
		const name = zip.toString("latin1", at + 46, nameEnd);
		let parent = 0;
		let depth = 0;
		let from = 0;
		for (
			let slash = name.indexOf("/");
			slash !== -1;
			slash = name.indexOf("/", from)
		) {
			if (++depth > MAX_DROP_PATH_DEPTH) {
				throw new Error(
					`The zip nests folders more than ${MAX_DROP_PATH_DEPTH} levels deep. Flatten them and upload again.`,
				);
			}
			const key = `${parent}/${name.slice(from, slash)}`;
			let folder = folders.get(key);
			if (folder === undefined) {
				folder = folders.size + 1;
				if (folder > MAX_DROP_ENTRIES) {
					throw new Error(
						`The zip has too many folders (limit ${MAX_DROP_ENTRIES}). Remove some and upload again.`,
					);
				}
				folders.set(key, folder);
			}
			parent = folder;
			from = slash + 1;
		}
		at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
	}
};

// Plans the extraction of an uploaded zip: drops __MACOSX, strips a single top-level folder, and
// rejects path traversal and symlinks/devices.
export const planDrop = (zip: Buffer): DropEntry[] => {
	assertBoundedListing(zip);
	const all = new AdmZip(zip).getEntries();
	if (all.length > MAX_DROP_ENTRIES) {
		throw new Error(
			`The zip has too many entries (${all.length}, limit ${MAX_DROP_ENTRIES})`,
		);
	}
	const entries = all.filter(
		(entry) => !entry.entryName.startsWith("__MACOSX"),
	);
	// adm-zip caps inflation at each entry's declared size, so bounding the
	// declared total bounds what getData() can allocate.
	const declared = entries.reduce((sum, entry) => sum + entry.header.size, 0);
	if (declared > MAX_DROP_UNCOMPRESSED_BYTES) throw tooLarge();
	let inflated = 0;
	const roots = entries.filter((entry) => {
		const parts = entry.entryName.split("/");
		return (
			parts.length === 1 ||
			(parts.length === 2 && entry.entryName.endsWith("/"))
		);
	});
	const rootFolder =
		roots.length === 1 && roots[0]?.isDirectory
			? (roots[0].entryName.split("/")[0] ?? "")
			: "";
	const result: DropEntry[] = [];
	for (const entry of entries) {
		if (DANGEROUS.has(fileType(entry))) {
			throw new Error(
				`Dangerous node entries are not allowed: ${entry.entryName}`,
			);
		}
		let path = entry.entryName.replace(/\\/g, "/");
		if (rootFolder && path.startsWith(`${rootFolder}/`)) {
			path = path.slice(rootFolder.length + 1);
		}
		path = path.replace(/\/+$/, "");
		if (!path) continue;
		const normalized = posix.normalize(path);
		if (
			normalized.startsWith("/") ||
			normalized === ".." ||
			normalized.startsWith("../") ||
			/[\0\r\n]/.test(normalized)
		) {
			throw new Error(
				`Path traversal detected: resolved path escapes output directory: ${entry.entryName}`,
			);
		}
		if (entry.isDirectory) {
			result.push({ type: "dir", path: normalized });
			continue;
		}
		const data = entry.getData();
		inflated += data.length;
		if (inflated > MAX_DROP_UNCOMPRESSED_BYTES) throw tooLarge();
		result.push({ type: "file", path: normalized, data });
	}
	return result;
};

// One `<kind> <base64 path>` line plus one base64 content line per entry,
// written by a small loop on the host (works over SSH without SFTP).
export const dropStream = (entries: DropEntry[]) =>
	entries
		.map((entry) =>
			entry.type === "dir"
				? `d ${Buffer.from(entry.path).toString("base64")}\n\n`
				: `f ${Buffer.from(entry.path).toString("base64")}\n${entry.data.toString("base64")}\n`,
		)
		.join("");

export const extractDrop = async (
	host: Host,
	zip: Buffer,
	dest: string,
	log: BuildLog,
	signal?: AbortSignal,
) => {
	const entries = planDrop(zip);
	log.line(
		`Extracting ${entries.filter((e) => e.type === "file").length} file(s) to ${dest}`,
	);
	const script = [
		"set -e",
		`dest=${quote(dest)}`,
		'rm -rf -- "$dest"',
		'mkdir -p -- "$dest"',
		'while IFS=" " read -r kind name && IFS= read -r data; do',
		'  path="$dest/$(printf %s "$name" | base64 -d)"',
		'  if [ "$kind" = d ]; then mkdir -p -- "$path"; continue; fi',
		'  mkdir -p -- "$(dirname -- "$path")"',
		'  printf %s "$data" | base64 -d > "$path"',
		"done",
	].join("\n");
	const result = await host.exec(script, {
		input: dropStream(entries),
		signal,
	});
	if (result.code !== 0) {
		throw new Error(
			`Extracting the zip failed: ${result.output.trim().slice(-500)}`,
		);
	}
};

export const downloadDrop = async (url: string, signal?: AbortSignal) => {
	const response = await fetch(url, { signal });
	if (!response.ok) {
		throw new Error(`Downloading the zip failed (HTTP ${response.status})`);
	}
	return Buffer.from(await response.arrayBuffer());
};
