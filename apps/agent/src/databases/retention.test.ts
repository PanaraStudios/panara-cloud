import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
	BACKUP_TIMESTAMP_GLOB,
	backupFilesInclude,
	volumeFilesInclude,
} from "../../../../packages/backend/convex/databases/backupFiles";
import { backupFileName } from "./backup";
import { volumeFileName } from "./volumes";

const date = new Date("2026-01-15T09:00:00.123Z");
const hasRclone = spawnSync("rclone", ["version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "panara-cloud-retention-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const matching = (include: string) => {
	const result = spawnSync(
		"rclone",
		["lsf", "--files-only", "--include", include, dir],
		{ encoding: "utf8", env: { ...process.env, RCLONE_CONFIG: "/dev/null" } },
	);
	expect(result.status).toBe(0);
	return result.stdout.split("\n").filter(Boolean).sort();
};

describe("backup file names", () => {
	test("end with the schedule's tag after the timestamp", () => {
		expect(backupFileName("postgres", "nightly", date, "abc1234")).toBe(
			"nightly-2026-01-15T09-00-00-123Z-abc1234.sql.gz",
		);
		expect(backupFileName("mongo", undefined, date, "abc1234")).toBe(
			"2026-01-15T09-00-00-123Z-abc1234.bson.gz",
		);
	});

	// Real rclone filter semantics: the same globs run against the bucket.
	test.skipIf(!hasRclone)(
		"retention of one schedule never matches another's files",
		() => {
			const files = [
				backupFileName("postgres", undefined, date, "aaaaaaa"),
				backupFileName("postgres", "nightly", date, "bbbbbbb"),
				backupFileName("postgres", "nightly-aaaaaaa", date, "ccccccc"),
				backupFileName("postgres", undefined, date),
				backupFileName("postgres", "nightly", date),
				backupFileName("mongo", undefined, date, "aaaaaaa"),
				"notes.sql.gz",
				"data-2026-01-15T09-00-00-123Z.tar",
				"data-old-2026-01-15T09-00-00-123Z.tar",
			];
			for (const file of files) writeFileSync(join(dir, file), "x");
			// The file list: the schedule's tagged files and the untagged ones of its name.
			expect(
				matching(
					backupFilesInclude({
						tag: "aaaaaaa",
						extension: ".sql.gz",
						untagged: true,
					}),
				),
			).toEqual([
				"2026-01-15T09-00-00-123Z-aaaaaaa.sql.gz",
				"2026-01-15T09-00-00-123Z.sql.gz",
			]);
			// Retention: only the schedule's tagged files, never an untagged one.
			expect(
				matching(
					backupFilesInclude({
						tag: "aaaaaaa",
						extension: ".sql.gz",
						untagged: false,
					}),
				),
			).toEqual(["2026-01-15T09-00-00-123Z-aaaaaaa.sql.gz"]);
			expect(
				matching(
					backupFilesInclude({
						tag: "bbbbbbb",
						customName: "nightly",
						extension: ".sql.gz",
						untagged: true,
					}),
				),
			).toEqual([
				"nightly-2026-01-15T09-00-00-123Z-bbbbbbb.sql.gz",
				"nightly-2026-01-15T09-00-00-123Z.sql.gz",
			]);
			expect(matching(`data-${BACKUP_TIMESTAMP_GLOB}.tar`)).toEqual([
				"data-2026-01-15T09-00-00-123Z.tar",
			]);
		},
	);

	test.skipIf(!hasRclone)(
		"volume backups: tagged names; untagged ones listed, never pruned",
		() => {
			const files = [
				volumeFileName({ volumeName: "data", fileTag: "vvvvvvv" }, date),
				volumeFileName({ volumeName: "data", fileTag: "wwwwwww" }, date),
				volumeFileName({ volumeName: "data" }, date),
				volumeFileName({ volumeName: "data-old" }, date),
			];
			for (const file of files) writeFileSync(join(dir, file), "x");
			expect(files[0]).toBe("data-2026-01-15T09-00-00-123Z-vvvvvvv.tar");
			expect(
				matching(
					volumeFilesInclude({
						tag: "vvvvvvv",
						volumeName: "data",
						untagged: true,
					}),
				),
			).toEqual([
				"data-2026-01-15T09-00-00-123Z-vvvvvvv.tar",
				"data-2026-01-15T09-00-00-123Z.tar",
			]);
			expect(
				matching(
					volumeFilesInclude({
						tag: "wwwwwww",
						volumeName: "data",
						untagged: false,
					}),
				),
			).toEqual(["data-2026-01-15T09-00-00-123Z-wwwwwww.tar"]);
		},
	);
});
