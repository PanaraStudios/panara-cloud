import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GIVE_UP_AFTER_MS, KILL_AFTER_MS } from "../host/ssh";
import {
	directoryExportCommand,
	directoryImportCommand,
	formatBytes,
	openProcessStream,
	pipeBetweenHosts,
	volumeExportCommand,
	volumeImportCommand,
} from "./transfer";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe("transfer commands", () => {
	test("quote names and keep owners", () => {
		expect(volumeExportCommand("data vol")).toContain("-v 'data vol:/data:ro'");
		expect(volumeImportCommand("v1")).toMatch(
			/^\$DOCKER volume create v1 >\/dev\/null && .* tar -xzf - --numeric-owner -C \/data$/,
		);
		expect(directoryExportCommand("/srv/a b")).toBe(
			"$SUDO tar -czf - --numeric-owner -C '/srv/a b' .",
		);
		expect(directoryImportCommand("/srv/x")).toBe(
			"$SUDO mkdir -p /srv/x && $SUDO tar -xzf - --numeric-owner -C /srv/x",
		);
		expect(formatBytes(512)).toBe("0.5 KiB");
		expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3.00 GiB");
	});

	test("pipes bytes between local commands and reports failures of either side", async () => {
		const local = { type: "local" as const };
		const bytes = await pipeBetweenHosts({
			source: { target: local, command: "printf 'hello world'" },
			target: { target: local, command: "test \"$(cat)\" = 'hello world'" },
		});
		expect(bytes).toBe(11);
		await expect(
			pipeBetweenHosts({
				source: { target: local, command: "echo boom >&2; exit 3" },
				target: { target: local, command: "cat >/dev/null" },
			}),
		).rejects.toThrow(/source exited with code 3: boom/);
		await expect(
			pipeBetweenHosts({
				source: { target: local, command: "yes | head -c 100000" },
				target: { target: local, command: "echo nope >&2; exit 4" },
			}),
		).rejects.toThrow(/target exited with code 4: nope/);
	});

	test("an abort stops both sides", async () => {
		const local = { type: "local" as const };
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 200);
		await expect(
			pipeBetweenHosts({
				source: { target: local, command: "sleep 30; echo late" },
				target: { target: local, command: "cat >/dev/null" },
				signal: controller.signal,
			}),
		).rejects.toThrow(/Cancelled/);
	});
});

describe("closing a stream on the panel's own host", () => {
	// Only what these commands reported about themselves is ever signalled here.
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
		throw new Error(`The command never wrote ${file}`);
	};

	afterEach(() => {
		vi.restoreAllMocks();
		for (const pid of reported.splice(0)) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
		for (const dir of dirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a command that ignores TERM is killed after the grace period", async () => {
		const dir = mkdtempSync(join(tmpdir(), "transfer-close-"));
		dirs.push(dir);
		const stream = await openProcessStream(
			{ type: "local" },
			`trap '' TERM; echo $$ > ${dir}/pid; while :; do sleep 0.1; done`,
		);
		const pid = await pidIn(join(dir, "pid"));
		// Until bash has set its trap, TERM alone would stop it.
		await pause(200);

		const kill = vi.spyOn(process, "kill");
		const started = Date.now();
		stream.close();
		stream.close();
		const ended = await Promise.race([
			stream.exit.then(() => true),
			pause(GIVE_UP_AFTER_MS).then(() => false),
		]);
		const took = Date.now() - started;
		// The command's own group and no other: never the agent's.
		const signalled = kill.mock.calls.map(([target, signal]) => [
			target,
			signal,
		]);
		kill.mockRestore();
		expect(ended).toBe(true);
		expect(took).toBeGreaterThanOrEqual(KILL_AFTER_MS - 100);
		expect(signalled).toEqual([
			[-pid, "SIGTERM"],
			[-pid, "SIGKILL"],
		]);
		expect(alive(pid)).toBe(false);
	}, 20_000);

	test("a close after the command has finished signals nothing", async () => {
		const stream = await openProcessStream({ type: "local" }, "true");
		expect(await stream.exit).toBe(0);

		// By now the command's process id may belong to something else.
		const kill = vi.spyOn(process, "kill");
		stream.close();
		await pause(KILL_AFTER_MS + 200);
		expect(kill).not.toHaveBeenCalled();
	}, 20_000);
});
