import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LocalHost } from "./local";
import { GIVE_UP_AFTER_MS, KILL_AFTER_MS } from "./ssh";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

// Only what these commands reported about themselves is ever signalled here.
const reported: number[] = [];
let dir: string;

const pidIn = async (name: string) => {
	for (let i = 0; i < 500; i++) {
		try {
			const pid = Number(readFileSync(join(dir, name), "utf8").trim());
			if (Number.isInteger(pid) && pid > 1) {
				reported.push(pid);
				return pid;
			}
		} catch {}
		await pause(10);
	}
	throw new Error(`The command never wrote ${name}`);
};

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "local-cancel-"));
});

afterEach(() => {
	vi.restoreAllMocks();
	for (const pid of reported.splice(0)) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	rmSync(dir, { recursive: true, force: true });
});

describe("cancelling a command on the panel's own host", () => {
	test("output and exit codes come back as before", async () => {
		const host = new LocalHost();
		const controller = new AbortController();
		const seen: string[] = [];
		const result = await host.exec("echo out; echo err >&2; exit 3", {
			onOutput: (text) => seen.push(text),
			signal: controller.signal,
		});
		expect(result.code).toBe(3);
		expect(result.output.split("\n").sort()).toEqual(["", "err", "out"]);
		expect(seen.join("")).toBe(result.output);
		expect(
			await host.run("cat", { input: "piped\n", signal: controller.signal }),
		).toBe("piped\n");
	});

	test("stops a quiet command and everything it started at once", async () => {
		const host = new LocalHost();
		const controller = new AbortController();
		// Like a `docker build` bash waits for: busy, printing nothing.
		const running = host.exec(
			`echo $$ > ${dir}/pid; sleep 300 & echo $! > ${dir}/child; wait; echo never`,
			{ signal: controller.signal },
		);
		const pid = await pidIn("pid");
		const child = await pidIn("child");
		expect(alive(child)).toBe(true);

		const kill = vi.spyOn(process, "kill");
		const started = Date.now();
		controller.abort();
		const result = await running;
		expect(Date.now() - started).toBeLessThan(KILL_AFTER_MS);
		// The command's own group and no other: never the agent's.
		const signalled = kill.mock.calls.map(([target]) => target);
		kill.mockRestore();
		expect(signalled.length).toBeGreaterThan(0);
		expect(new Set(signalled)).toEqual(new Set([-pid]));
		expect(result.code).toBeNull();
		expect(result.output).not.toContain("never");
		// Nothing is left behind, including the background child.
		expect(await gone(child)).toBe(true);
		expect(await gone(pid)).toBe(true);
	});

	test("a command that ignores TERM is killed", async () => {
		const host = new LocalHost();
		const controller = new AbortController();
		const running = host.exec(
			`trap '' TERM; echo $$ > ${dir}/pid; while :; do sleep 0.1; done`,
			{ signal: controller.signal },
		);
		const pid = await pidIn("pid");
		await pause(200);
		const started = Date.now();
		controller.abort();
		const result = await running;
		const took = Date.now() - started;
		expect(took).toBeGreaterThanOrEqual(KILL_AFTER_MS - 100);
		expect(took).toBeLessThan(GIVE_UP_AFTER_MS);
		expect(result.code).toBeNull();
		expect(await gone(pid)).toBe(true);
	});

	test("what ignores TERM and holds none of the command's pipes is killed too", async () => {
		const host = new LocalHost();
		const controller = new AbortController();
		// The pipes close as soon as the command itself is gone.
		const running = host.exec(
			`(trap '' TERM; exec sleep 300 </dev/null >/dev/null 2>&1) & echo $! > ${dir}/child; wait`,
			{ signal: controller.signal },
		);
		const child = await pidIn("child");
		// Until the subshell has set its trap, TERM alone would stop it.
		await pause(300);

		const started = Date.now();
		controller.abort();
		await running;
		expect(Date.now() - started).toBeLessThan(KILL_AFTER_MS);
		expect(await gone(child)).toBe(true);
	});

	test("a command started after the cancel is stopped at once", async () => {
		const host = new LocalHost();
		const controller = new AbortController();
		controller.abort();
		const started = Date.now();
		const result = await host.exec(`sleep 300; echo never > ${dir}/ran`, {
			signal: controller.signal,
		});
		expect(Date.now() - started).toBeLessThan(KILL_AFTER_MS);
		expect(result).toEqual({ code: null, output: "" });
		expect(() => readFileSync(join(dir, "ran"))).toThrow();
	});

	test("a cancel after the command has finished signals nothing", async () => {
		const host = new LocalHost();
		const controller = new AbortController();
		const result = await host.exec("echo done", { signal: controller.signal });
		expect(result).toEqual({ code: 0, output: "done\n" });

		// By now the command's process id may belong to something else.
		const kill = vi.spyOn(process, "kill");
		controller.abort();
		controller.abort();
		await pause(KILL_AFTER_MS + 200);
		expect(kill).not.toHaveBeenCalled();
	});
});
