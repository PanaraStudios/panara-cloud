import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { KILL_AFTER_MS } from "../host/ssh";
import type { ExecOptions, Host } from "../host/types";
import {
	archiveCommand,
	convexAdminKey,
	exportConvexSnapshot,
	panelBackupFile,
	restoreDir,
	restorePanelBackup,
	runPanelBackup,
	SECRETS_FILE,
	secretsContent,
} from "./panelBackup";

// A script of the test's that stands in for the Convex CLI: it is started
// with the options the export chose for the CLI.
const cli = vi.hoisted(() => ({ script: null as string | null }));
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	return {
		...actual,
		spawn: ((command: string, args: string[], options: object) =>
			actual.spawn(
				command,
				cli.script === null ? args : ["-e", cli.script],
				options,
			)) as typeof actual.spawn,
	};
});

const destination = {
	accessKey: "a",
	secretAccessKey: "s",
	bucket: "b",
	region: "us-east-1",
	endpoint: "http://10.0.0.5:9000",
	additionalFlags: [],
};

// Records every command; scripts piped to bash arrive as `input`.
const fakeHost = (reply: (command: string, input?: string) => string) => {
	const calls: { command: string; input?: string }[] = [];
	const exec = async (command: string, options?: ExecOptions) => {
		calls.push({ command, input: options?.input });
		return { code: 0, output: reply(command, options?.input) };
	};
	const host = {
		kind: "local",
		exec,
		run: async (command: string, options?: ExecOptions) =>
			(await exec(command, options)).output,
	} as unknown as Host;
	return { host, calls };
};

describe("panel backups", () => {
	test("archives the base directory and the snapshot, minus bulky or transient paths", () => {
		const command = archiveCommand(
			"/etc/panara-cloud/",
			"/tmp/stage/convex-snapshot.zip",
		);
		expect(command).toContain(
			"-C /etc panara-cloud -C /tmp/stage convex-snapshot.zip",
		);
		for (const excluded of [
			"panara-cloud/tools",
			"panara-cloud/volume-backups",
			"panara-cloud/patch-repos",
			"panara-cloud/panel-restore",
			"panara-cloud/applications/\\*/code/.git",
		]) {
			expect(command).toContain(`--exclude=${excluded}`);
		}
		expect(archiveCommand("/srv/x")).toContain("-C /srv x; s=$?");
		expect(() => archiveCommand("relative")).toThrow(/Invalid base path/);
	});

	test("names files by time and stages restores under the base", () => {
		const now = new Date("2026-03-01T10:20:30.400Z");
		expect(panelBackupFile("panara-cloud-panel/daily/", now)).toBe(
			"panara-cloud-panel/daily/panel-backup-2026-03-01T10-20-30-400Z.tar.gz",
		);
		expect(restoreDir("/etc/panara-cloud", now)).toBe(
			"/etc/panara-cloud/panel-restore/2026-03-01T10-20-30-400Z",
		);
	});

	test("reads the admin key from the environment or a file, never from Convex", async () => {
		const dir = await mkdtemp(join(tmpdir(), "panel-key-"));
		try {
			const file = join(dir, "key");
			await writeFile(file, "file-key\n");
			expect(
				await convexAdminKey({ PANARA_CLOUD_CONVEX_ADMIN_KEY: " k " }),
			).toBe("k");
			expect(
				await convexAdminKey({ PANARA_CLOUD_CONVEX_ADMIN_KEY_FILE: file }),
			).toBe("file-key");
			expect(await convexAdminKey({})).toBeNull();
			await expect(
				exportConvexSnapshot(dir, { log: () => {}, env: {} }),
			).rejects.toThrow(/No Convex URL or admin key/);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("includes the deployment secrets through stdin and removes the staged copy", async () => {
		const key = "c2VjcmV0cy1rZXktdmFsdWU=";
		const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n";
		const secrets = [
			{ name: "SECRETS_KEY", value: key },
			{ name: "AGENT_JWT_PRIVATE_KEY", value: pem },
		];
		const { host, calls } = fakeHost((command, input) =>
			command.includes("mktemp -d")
				? "/tmp/key-dir\n"
				: input?.includes("lsjson")
					? "[]"
					: "",
		);
		await runPanelBackup(
			host,
			{ folder: "panara-cloud-panel/", destination, secrets },
			{ log: () => {} },
		);
		const stage = calls.find((call) => call.command.includes("mktemp -d"));
		expect(stage?.input).toBe(secretsContent(secrets));
		const lines = stage?.input?.trim().split("\n") ?? [];
		expect(lines).toHaveLength(2);
		expect(
			Buffer.from(lines[1]?.split("=")[1] ?? "", "base64").toString(),
		).toBe(pem);
		expect(stage?.command).toContain("umask 077");
		const backup = calls.find((call) => call.input?.includes("rclone rcat"));
		expect(backup?.input).toContain(`-C /tmp/key-dir ${SECRETS_FILE}`);
		expect(calls.every((call) => !call.command.includes(key))).toBe(true);
		expect(
			calls.some((call) => call.input?.includes(key) && call !== stage),
		).toBe(false);
		const removed = calls.findIndex(
			(call) => call.command === "rm -rf /tmp/key-dir",
		);
		expect(removed).toBeGreaterThan(calls.indexOf(backup ?? calls[0]));
	});

	test("leaves the key out unless asked", async () => {
		const { host, calls } = fakeHost(() => "[]");
		await runPanelBackup(
			host,
			{ folder: "panara-cloud-panel/", destination },
			{ log: () => {} },
		);
		expect(calls.some((call) => call.command.includes("mktemp -d"))).toBe(
			false,
		);
	});

	test("a restore stages the secrets next to the snapshot", async () => {
		const now = new Date("2026-03-01T10:20:30.400Z");
		const { host } = fakeHost(() => "SNAPSHOT=yes\nSECRETS=yes\n");
		const logs: string[] = [];
		const result = await restorePanelBackup(
			host,
			{ backupFile: "panara-cloud-panel/x.tar.gz", destination },
			{ log: (text) => logs.push(text), now },
		);
		expect(result.secrets).toBe(
			`${restoreDir("/etc/panara-cloud", now)}/${SECRETS_FILE}`,
		);
		expect(logs.join("")).toMatch(/base64 -d .*convex env set/);
	});

	test("a restore of an older archive stages its encryption key", async () => {
		const now = new Date("2026-03-01T10:20:30.400Z");
		const { host } = fakeHost(() => "LEGACY_KEY=yes\n");
		const logs: string[] = [];
		const result = await restorePanelBackup(
			host,
			{ backupFile: "panara-cloud-panel/x.tar.gz", destination },
			{ log: (text) => logs.push(text), now },
		);
		expect(result.secrets).toBe(
			`${restoreDir("/etc/panara-cloud", now)}/encryption-key.env`,
		);
		expect(logs.join("")).toMatch(/SECRETS_KEY/);
	});

	test("rejects env names that could break the secrets file", () => {
		expect(() => secretsContent([{ name: "A=B", value: "x" }])).toThrow(
			/Invalid env name/,
		);
	});
});

describe("cancelling the snapshot export", () => {
	const pause = (ms: number) =>
		new Promise((resolve) => setTimeout(resolve, ms));
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	const gone = async (pid: number) => {
		for (let i = 0; i < 200 && alive(pid); i++) await pause(10);
		return !alive(pid);
	};
	// Only what the stand-in reported about itself is ever signalled here.
	const reported: number[] = [];
	const dirs: string[] = [];
	const pidIn = async (file: string) => {
		for (let i = 0; i < 1000; i++) {
			try {
				const pid = Number(readFileSync(file, "utf8").trim());
				if (Number.isInteger(pid) && pid > 1) {
					reported.push(pid);
					return pid;
				}
			} catch {}
			await pause(10);
		}
		throw new Error(`The stand-in never wrote ${file}`);
	};
	// Starts a child of its own, as the CLI may, and never ends by itself.
	const standIn = (ignoreTerm: boolean) =>
		[
			ignoreTerm ? 'process.on("SIGTERM", () => {});' : "",
			'const { spawn } = require("node:child_process");',
			'const { writeFileSync } = require("node:fs");',
			'const child = spawn("sleep", ["300"], { stdio: "ignore" });',
			'writeFileSync(process.env.PID_DIR + "/child", String(child.pid));',
			'writeFileSync(process.env.PID_DIR + "/pid", String(process.pid));',
			"setInterval(() => {}, 1000);",
		].join("\n");
	const start = async (ignoreTerm: boolean) => {
		const dir = await mkdtemp(join(tmpdir(), "panel-export-"));
		dirs.push(dir);
		cli.script = standIn(ignoreTerm);
		const controller = new AbortController();
		const outcome = exportConvexSnapshot(dir, {
			log: () => {},
			signal: controller.signal,
			env: {
				PATH: process.env.PATH,
				PID_DIR: dir,
				PANARA_CLOUD_CONVEX_SELF_HOSTED_URL: "http://backend.invalid",
				PANARA_CLOUD_CONVEX_ADMIN_KEY: "admin-key",
			},
		}).then(
			() => "resolved",
			(error: Error) => error.message,
		);
		return {
			controller,
			outcome,
			pid: await pidIn(join(dir, "pid")),
			child: await pidIn(join(dir, "child")),
		};
	};

	afterEach(async () => {
		vi.restoreAllMocks();
		cli.script = null;
		for (const pid of reported.splice(0)) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
		for (const dir of dirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("stops the CLI and what it started at once", async () => {
		const { controller, outcome, pid, child } = await start(false);
		const kill = vi.spyOn(process, "kill");
		const started = Date.now();
		controller.abort();
		const message = await outcome;
		expect(Date.now() - started).toBeLessThan(KILL_AFTER_MS);
		// The CLI's own group and no other: never the agent's.
		const signalled = kill.mock.calls.map(([target]) => target);
		kill.mockRestore();
		expect(await gone(child)).toBe(true);
		expect(await gone(pid)).toBe(true);
		expect(signalled.length).toBeGreaterThan(0);
		expect(new Set(signalled)).toEqual(new Set([-pid]));
		expect(message).toBe("Cancelled");
	}, 20_000);

	test("kills a CLI that ignores TERM after the grace period", async () => {
		const { controller, outcome, pid } = await start(true);
		// Until the stand-in has set its handler, TERM alone would stop it.
		await pause(200);
		const started = Date.now();
		controller.abort();
		const message = await outcome;
		expect(Date.now() - started).toBeGreaterThanOrEqual(KILL_AFTER_MS - 100);
		expect(await gone(pid)).toBe(true);
		expect(message).toBe("Cancelled");
	}, 20_000);

	test("signals nothing for a cancel after the export has ended", async () => {
		const dir = await mkdtemp(join(tmpdir(), "panel-export-"));
		dirs.push(dir);
		cli.script = "process.exit(0)";
		const controller = new AbortController();
		await exportConvexSnapshot(dir, {
			log: () => {},
			signal: controller.signal,
			env: {
				PANARA_CLOUD_CONVEX_SELF_HOSTED_URL: "http://backend.invalid",
				PANARA_CLOUD_CONVEX_ADMIN_KEY: "admin-key",
			},
		});
		const kill = vi.spyOn(process, "kill");
		controller.abort();
		await pause(KILL_AFTER_MS + 200);
		expect(kill).not.toHaveBeenCalled();
	}, 20_000);
});
