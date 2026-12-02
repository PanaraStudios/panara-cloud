import { describe, expect, test } from "vitest";
import {
	BACKUP_TIMESTAMP_GLOB,
	backupFilesInclude,
	backupFileTag,
	volumeFilesInclude,
} from "./backupFiles";

describe("backup file tags", () => {
	test("are stable, short lowercase base36 and differ per schedule", () => {
		const a = backupFileTag("k57a0000000000000000000000000001");
		expect(a).toBe(backupFileTag("k57a0000000000000000000000000001"));
		expect(a).toMatch(/^[0-9a-z]{7}$/);
		expect(backupFileTag("k57a0000000000000000000000000002")).not.toBe(a);
	});

	test("the include takes tagged files, and untagged ones only when allowed", () => {
		expect(
			backupFilesInclude({
				tag: "abc1234",
				extension: ".sql.gz",
				untagged: true,
			}),
		).toBe(`{*-abc1234,${BACKUP_TIMESTAMP_GLOB}}.sql.gz`);
		expect(
			backupFilesInclude({
				tag: "abc1234",
				customName: "nightly",
				extension: ".bson.gz",
				untagged: true,
			}),
		).toBe(`{*-abc1234,nightly-${BACKUP_TIMESTAMP_GLOB}}.bson.gz`);
		expect(
			backupFilesInclude({
				tag: "abc1234",
				customName: "nightly",
				extension: ".sql.gz",
				untagged: false,
			}),
		).toBe("*-abc1234.sql.gz");
		expect(
			volumeFilesInclude({
				tag: "abc1234",
				volumeName: "data",
				untagged: true,
			}),
		).toBe(`{*-abc1234,data-${BACKUP_TIMESTAMP_GLOB}}.tar`);
		expect(
			volumeFilesInclude({
				tag: "abc1234",
				volumeName: "data",
				untagged: false,
			}),
		).toBe("*-abc1234.tar");
	});
});
