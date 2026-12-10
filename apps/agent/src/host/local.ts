import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import Dockerode from "dockerode";
import { OutputTail } from "./output";
import { GIVE_UP_AFTER_MS, KILL_AFTER_MS } from "./ssh";
import {
	type ExecOptions,
	type ExecResult,
	type Host,
	HostCommandError,
} from "./types";

const signalGroup = (child: ChildProcess, signal: "SIGTERM" | "SIGKILL") => {
	const group = child.pid;
	// Never 0 or 1: `kill(-0)` is the agent's own group, `kill(-1)`
	// every process it may signal.
	if (group === undefined || group <= 1) return;
	try {
		process.kill(-group, signal);
	} catch {
		// Nothing of the group is left.
	}
};

// For a child spawned `detached`, the leader of a process group of its own.
// The function returned stops the whole group: TERM, then KILL for what
// ignored it, after the grace period or as soon as the child's pipes close
// (what holds none of them is still running then). Once the child has
// closed nothing is signalled: its process id may belong to something else.
export const groupStopper = (child: ChildProcess) => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	let signalled = false;
	let killed = false;
	const kill = () => {
		if (killed) return;
		killed = true;
		signalGroup(child, "SIGKILL");
	};
	child.once("close", () => {
		closed = true;
		clearTimeout(timer);
		if (signalled) kill();
	});
	return () => {
		if (closed || signalled) return;
		signalled = true;
		signalGroup(child, "SIGTERM");
		timer = setTimeout(kill, KILL_AFTER_MS);
	};
};

export class LocalHost implements Host {
	readonly kind = "local" as const;
	readonly label = "local";
	private client: Dockerode | undefined;

	exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
		return new Promise((resolve, reject) => {
			// The leader of a process group of its own, as sshd makes a remote
			// command: a cancel that signalled bash alone would leave what it
			// started (a build, a clone, a pipeline) running.
			const child = spawn("bash", ["-c", command], {
				detached: true,
				stdio: ["pipe", "pipe", "pipe"],
			});
			const stop = groupStopper(child);
			const output = new OutputTail();
			let giveUp: ReturnType<typeof setTimeout> | undefined;
			let settled = false;
			const settle = (result: ExecResult | Error) => {
				if (settled) return;
				settled = true;
				clearTimeout(giveUp);
				options.signal?.removeEventListener("abort", onAbort);
				if (result instanceof Error) reject(result);
				else resolve(result);
			};
			const onAbort = () => {
				if (settled || giveUp) return;
				stop();
				// What left the group and still holds the command's pipes (a
				// daemon it started) outlives KILL; the job stops waiting for it.
				giveUp = setTimeout(() => {
					child.stdout.destroy();
					child.stderr.destroy();
					settle({ code: null, output: output.value() });
				}, GIVE_UP_AFTER_MS);
			};
			const collect = (data: Buffer) => {
				const text = data.toString("utf8");
				output.append(text);
				options.onOutput?.(text);
			};
			child.stdout.on("data", collect);
			child.stderr.on("data", collect);
			child.on("error", settle);
			child.on("close", (code) => settle({ code, output: output.value() }));
			// A command that exits without reading stdin makes this write fail
			// with EPIPE; unhandled, that would crash the process.
			child.stdin.on("error", () => {});
			child.stdin.end(options.input ?? "");
			if (options.signal?.aborted) onAbort();
			else options.signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	async run(command: string, options?: ExecOptions): Promise<string> {
		const result = await this.exec(command, options);
		if (result.code !== 0) {
			throw new HostCommandError(command, result.code, result.output);
		}
		return result.output;
	}

	async writeFile(path: string, content: string, mode = 0o644): Promise<void> {
		await mkdir(dirname(path), { recursive: true });
		const temp = `${dirname(path)}/.panara-cloud-write.${process.pid}.${randomUUID()}`;
		await writeFile(temp, content, { mode });
		await rename(temp, path);
	}

	async readFile(path: string): Promise<string | null> {
		try {
			return await readFile(path, "utf8");
		} catch {
			return null;
		}
	}

	docker(): Dockerode {
		this.client ??= new Dockerode();
		return this.client;
	}

	close() {}
}
