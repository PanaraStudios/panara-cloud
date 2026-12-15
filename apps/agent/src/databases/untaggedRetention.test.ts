import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { LocalHost } from "../host/local";
import type { ExecOptions, Host } from "../host/types";
import { quote } from "../lib/shell";
import { runDatabaseBackup, UNTAGGED_RETENTION_SKIPPED } from "./backup";
import type { Destination } from "./rclone";
import { runVolumeBackup } from "./volumes";

// The backups run in a real bash with docker and rclone replaced by stubs
// that log every rclone call; listing the folder would offer two old files.
let dir: string;
let host: Host;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "panara-cloud-untagged-"));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	const listing = JSON.stringify([
		{ Path: "a.sql.gz", Name: "a.sql.gz", Size: 1, IsDir: false },
		{ Path: "b.sql.gz", Name: "b.sql.gz", Size: 1, IsDir: false },
	]);
	const stubs: Record<string, string> = {
		docker: `case "$1" in ps) echo cid ;; service) echo sid ;; exec) echo dump ;; esac; exit 0`,
		rclone: `echo "rclone $1" >> ${quote(join(dir, "rclone-calls"))}; case "$1" in lsjson) echo ${quote(listing)} ;; rcat) cat >/dev/null ;; esac; exit 0`,
	};
	for (const [name, body] of Object.entries(stubs)) {
		writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
	}
	const local = new LocalHost();
	const withStubs = (command: string) =>
		`export PATH=${quote(bin)}:"$PATH"\n${command}`;
	host = {
		...local,
		kind: local.kind,
		label: local.label,
		exec: (command: string, options?: ExecOptions) =>
			local.exec(withStubs(command), options),
		run: (command: string, options?: ExecOptions) =>
			local.run(withStubs(command), options),
	} as Host;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const destination: Destination = {
	accessKey: "a",
	secretAccessKey: "s",
	bucket: "b",
	region: "r",
	endpoint: "http://e",
	additionalFlags: [],
};

const rcloneCalls = () =>
	readFileSync(join(dir, "rclone-calls"), "utf8").trim().split("\n");

describe("a panel that gives no file tag (older, or rolled back)", () => {
	test("database backups keep every older file and say why", async () => {
		const lines: string[] = [];
		const result = await runDatabaseBackup(
			host,
			{
				databaseType: "postgres",
				database: "db",
				keepLatestCount: 1,
				folder: "app/",
				target: { kind: "swarm", appName: "app" },
				credentials: { password: "pw" },
				destination,
			},
			{ log: (text) => lines.push(text) },
		);
		expect(result.pruned).toEqual([]);
		expect(rcloneCalls()).toEqual(["rclone rcat"]);
		expect(lines).toContain(`${UNTAGGED_RETENTION_SKIPPED}\n`);
	});

	test("volume backups too", async () => {
		const lines: string[] = [];
		const result = await runVolumeBackup(
			host,
			{
				volumeName: "data",
				turnOff: false,
				keepLatestCount: 1,
				folder: "app/",
				service: { kind: "swarm", serviceName: "app" },
				destination,
			},
			{ log: (text) => lines.push(text) },
		);
		expect(result.pruned).toEqual([]);
		expect(
			rcloneCalls().filter((call) => call === "rclone deletefile"),
		).toEqual([]);
		expect(lines).toContain(`${UNTAGGED_RETENTION_SKIPPED}\n`);
	});

	test("with a tag, retention runs on the schedule's own files", async () => {
		const result = await runDatabaseBackup(
			host,
			{
				databaseType: "postgres",
				database: "db",
				fileTag: "abc1234",
				keepLatestCount: 1,
				folder: "app/",
				target: { kind: "swarm", appName: "app" },
				credentials: { password: "pw" },
				destination,
			},
			{ log: () => {} },
		);
		expect(rcloneCalls()).toContain("rclone lsjson");
		expect(result.pruned).toHaveLength(1);
	});
});
