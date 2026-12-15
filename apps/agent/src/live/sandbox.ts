import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type Dockerode from "dockerode";
import type { Host } from "../host/types";
import { HIDDEN_FROM_TRAEFIK, PANARA_CLOUD_LABEL } from "../lib/constants";
import { allowStatus } from "../lib/dockerStatus";
import { quote } from "../lib/shell";
import type { LiveConnection } from "./connection";
import {
	FileError,
	listContainerDir,
	normalizePath,
	readContainerFile,
} from "./files";
import { CLOSE } from "./protocol";
import {
	errorMessage,
	type SessionContext,
	type SessionHandler,
} from "./session";
import { packEntry } from "./tar";

export const SANDBOX_LABEL = "panara-cloud.sandbox";
export const SANDBOX_ID_LABEL = "panara-cloud.sandbox.id";
export const SANDBOX_ISOLATED_NETWORK = "panara-cloud-sandboxes-isolated";
export const SANDBOX_INTERNET_NETWORK = "panara-cloud-sandboxes";
const STATE_DIR = "/.panara-cloud";
const ACTIVITY_FILE = `${STATE_DIR}/activity`;
const TIMEOUT_FILE = `${STATE_DIR}/timeout`;
const ROOT_USER = "0:0";
const IDLE_CHECK_SECONDS = 5;
const MARKER_ENV = "PANARA_CLOUD_EXEC_ID";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_EXEC_OUTPUT = 1024 * 1024;
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
const MAX_EXEC_TIMEOUT_MS = 600_000;
const KILL_GRACE_MS = 2000;
// Requests a session may have waiting or running, and their payload bytes:
// room for two of the largest file writes.
const MAX_QUEUED = 4;
const MAX_QUEUED_BYTES = 32 * 1024 * 1024;

const requestBytes = (payload: Record<string, unknown>) =>
	(typeof payload.content === "string" ? payload.content.length : 0) +
	(typeof payload.cmd === "string" ? payload.cmd.length : 0) +
	(payload.env === undefined ? 0 : JSON.stringify(payload.env).length);
export const TIMEOUT_EXIT_CODE = 124;
const GONE_TOKEN = "__PANARA_CLOUD_SANDBOX_GONE__";
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type NetworkMode = "isolated" | "internet";

export type SandboxSpec = {
	sandboxId: string;
	organizationId: string;
	image: string;
	cpu: number;
	memoryMb: number;
	pidsLimit: number;
	networkMode: NetworkMode;
	env: string | null;
	workdir: string;
	timeoutMs: number;
	deadlineAt: number;
	runtime: string | null;
};

export const sandboxContainerName = (sandboxId: string) =>
	`panara-cloud-sandbox-${sandboxId}`;

export const sandboxNetworkName = (mode: NetworkMode) =>
	mode === "internet" ? SANDBOX_INTERNET_NETWORK : SANDBOX_ISOLATED_NETWORK;

const timeoutSeconds = (timeoutMs: number) => Math.ceil(timeoutMs / 1000);

// The container's main process. It records the idle timeout, then sleeps
// until the deadline while a background loop ends it once no exec has
// touched the activity file for that long.
export const lifetimeCommand = (deadlineAt: number, timeoutMs: number) => {
	const every = IDLE_CHECK_SECONDS;
	const quietly = (command: string, file: string) =>
		`${command} 2>/dev/null > ${file}`;
	const prepare = [
		`mkdir -p ${STATE_DIR} 2>/dev/null`,
		quietly(`echo ${timeoutSeconds(timeoutMs)}`, TIMEOUT_FILE),
		quietly("echo 0", ACTIVITY_FILE),
		`chmod 666 ${ACTIVITY_FILE} 2>/dev/null`,
	];
	// An exec writes 1 to the activity file; each tick reads and resets it.
	// The timeout is read again every tick, as setSandboxTimeout may change it.
	const watchdog = [
		"(",
		"idle=0",
		`while sleep ${every}; do`,
		`x=; read -r x 2>/dev/null < ${ACTIVITY_FILE}`,
		`if [ "$x" = 1 ]; then ${quietly("echo 0", ACTIVITY_FILE)}; idle=0; else idle=$((idle + ${every})); fi`,
		`i=; read -r i 2>/dev/null < ${TIMEOUT_FILE}`,
		`case "$i" in ''|*[!0-9]*) continue;; esac`,
		`if [ "$idle" -ge "$i" ]; then kill $$; exit 0; fi`,
		"done",
		") &",
	];
	const untilDeadline = `exec sleep $(( ${Math.floor(deadlineAt / 1000)} - $(date +%s) ))`;
	return ["sh", "-c", [...prepare, ...watchdog, untilDeadline].join("\n")];
};

export const timeoutCommand = (timeoutMs: number) =>
	`echo ${timeoutSeconds(timeoutMs)} > ${TIMEOUT_FILE} && echo 1 > ${ACTIVITY_FILE}`;

export const withActivity = (cmd: string) =>
	`echo 1 2>/dev/null > ${ACTIVITY_FILE}; ${cmd}`;

// KEY=value lines only: blank lines, comments and lines without `=` go.
const isAssignment = (line: string) =>
	line !== "" && line[0] !== "#" && line.includes("=");

export const parseEnvLines = (env: string | null): string[] =>
	env
		? env
				.split("\n")
				.map((line) => line.trim())
				.filter(isAssignment)
		: [];

const numericId = (text: string | undefined) => {
	const id = Number.parseInt(text ?? "", 10);
	return Number.isInteger(id) && id >= 0 ? id : null;
};

// `uid[:gid]`; without a usable gid the group is the uid, and without a
// usable uid it is root.
export const parseUser = (user: string): { uid: number; gid: number } => {
	const [uidText, gidText = uidText] = user.split(":");
	const uid = numericId(uidText);
	if (uid === null) return { uid: 0, gid: 0 };
	return { uid, gid: numericId(gidText) ?? uid };
};

// What every sandbox runs with whatever its plan: no capabilities, no
// privilege gain, no restarts, and a small log.
const LOCKED_DOWN: Dockerode.HostConfig = {
	Init: true,
	CapDrop: ["ALL"],
	SecurityOpt: ["no-new-privileges"],
	RestartPolicy: { Name: "no" },
	AutoRemove: true,
	LogConfig: {
		Type: "json-file",
		Config: { "max-size": "10m", "max-file": "1" },
	},
};

const MIB = 1024 * 1024;

export const containerOptions = (
	spec: SandboxSpec,
): Dockerode.ContainerCreateOptions => {
	const memory = Math.round(spec.memoryMb * MIB);
	return {
		name: sandboxContainerName(spec.sandboxId),
		Image: spec.image,
		// The image's own entrypoint would get the lifetime command as arguments.
		Entrypoint: [""],
		Cmd: lifetimeCommand(spec.deadlineAt, spec.timeoutMs),
		WorkingDir: spec.workdir,
		Env: [`HOME=${spec.workdir}`, ...parseEnvLines(spec.env)],
		User: ROOT_USER,
		Labels: {
			...HIDDEN_FROM_TRAEFIK,
			[PANARA_CLOUD_LABEL]: "true",
			[SANDBOX_LABEL]: "true",
			[SANDBOX_ID_LABEL]: spec.sandboxId,
			"panara-cloud.organization": spec.organizationId,
		},
		HostConfig: {
			...LOCKED_DOWN,
			NanoCpus: Math.round(spec.cpu * 1e9),
			// Swap equal to memory: no swap on top of the limit.
			Memory: memory,
			MemorySwap: memory,
			PidsLimit: spec.pidsLimit,
			NetworkMode: sandboxNetworkName(spec.networkMode),
			...(spec.runtime && { Runtime: spec.runtime }),
		},
	};
};

export const ensureImage = async (host: Host, image: string) => {
	const inspect = await host.exec(
		`docker image inspect ${quote(image)} >/dev/null 2>&1`,
	);
	if (inspect.code === 0) return;
	await host.run(`docker pull ${quote(image)}`);
};

const ICC_OPTION = "com.docker.network.bridge.enable_icc";

// Sandboxes share a network without reaching each other (inter-container
// traffic off), and the isolated one has no route out. A network made
// without that setting is replaced, but only while nothing is attached.
export const ensureNetwork = async (docker: Dockerode, mode: NetworkMode) => {
	const name = sandboxNetworkName(mode);
	const network = docker.getNetwork(name);
	const current: Dockerode.NetworkInspectInfo | undefined = await network
		.inspect()
		.catch(allowStatus(404));
	if (current?.Options?.[ICC_OPTION] === "false") return name;
	if (current) {
		const attached = Object.keys(current.Containers ?? {}).length;
		if (attached > 0) {
			throw new Error(
				`Network ${name} allows traffic between containers and is in use`,
			);
		}
		await network.remove();
	}
	await docker
		.createNetwork({
			Name: name,
			Driver: "bridge",
			Internal: mode === "isolated",
			CheckDuplicate: true,
			Options: { [ICC_OPTION]: "false" },
			Labels: { [PANARA_CLOUD_LABEL]: "true", [SANDBOX_LABEL]: "true" },
		})
		.catch(allowStatus(409));
	return name;
};

// Without -a, `docker cp` applies the uid/gid from the tar headers (with -a
// it would chown to the container's user, root here), so files land owned
// by the sandbox user although the container has no CAP_CHOWN.
const copyTarCommand = (containerId: string, dir: string) =>
	`base64 -d | docker cp - ${quote(`${containerId}:${dir}`)}`;

type Runner = (
	command: string,
	input?: string,
) => Promise<{ code: number | null; output: string }>;

const hostRunner =
	(host: Host): Runner =>
	(command, input) =>
		host.exec(command, { input });

const connRunner =
	(conn: LiveConnection): Runner =>
	async (command, input) => {
		const result = await conn.run(command, { input });
		return { code: result.code, output: `${result.stdout}${result.stderr}` };
	};

// The workdir has to belong to the sandbox user, and the container can't
// chown (no CAP_CHOWN): it goes in as a tar entry that names its owner.
const createWorkdir = async (
	run: Runner,
	containerId: string,
	workdir: string,
	user: string,
) => {
	const base = posix.basename(workdir);
	if (!base) return;
	const parent = posix.dirname(workdir);
	if (parent !== "/") {
		const mkdir = `mkdir -p ${quote(parent)}`;
		await run(`docker exec -u ${ROOT_USER} ${quote(containerId)} ${mkdir}`);
	}
	const entry = packEntry({
		name: base,
		type: "directory",
		...parseUser(user),
	});
	const copied = await run(
		copyTarCommand(containerId, parent),
		entry.toString("base64"),
	);
	if (copied.code !== 0) {
		throw new Error(`Could not create ${workdir}: ${copied.output.trim()}`);
	}
};

// The lifetime command needs sh, sleep and date; without them the main
// process ends at once.
export class SandboxExitedError extends Error {
	override message =
		"The container exited right after starting. Sandbox images must include sh, sleep and date.";
}

export const startSandboxContainer = async (
	host: Host,
	spec: SandboxSpec & { user: string },
	log: (line: string) => void,
): Promise<string> => {
	const docker = host.docker();
	log(`Ensuring image ${spec.image}`);
	await ensureImage(host, spec.image);
	await ensureNetwork(docker, spec.networkMode);
	const container = await docker.createContainer(containerOptions(spec));
	const bringUp = async () => {
		await container.start();
		await createWorkdir(
			hostRunner(host),
			container.id,
			spec.workdir,
			spec.user,
		);
		const state = await container.inspect().then(
			({ State }) => State,
			() => null,
		);
		if (!state?.Running) throw new SandboxExitedError();
		return container.id;
	};
	// A sandbox that didn't come up is not left behind.
	return bringUp().catch(async (error: unknown) => {
		await container.remove({ force: true }).catch(() => {});
		throw error;
	});
};

export const removeSandboxContainer = async (host: Host, sandboxId: string) => {
	const name = sandboxContainerName(sandboxId);
	await host.exec(
		`docker stop -t 2 ${quote(name)} >/dev/null 2>&1; docker rm -f ${quote(name)} >/dev/null 2>&1; true`,
	);
};

export const setSandboxTimeout = async (
	host: Host,
	containerId: string,
	timeoutMs: number,
) => {
	await host.run(
		`docker exec -u ${ROOT_USER} ${quote(containerId)} sh -c ${quote(timeoutCommand(timeoutMs))}`,
	);
};

export const killScript = (marker: string) =>
	[
		"n=$(printf '\\nx'); n=${n%x}",
		"for f in /proc/[0-9]*/environ; do",
		"e=$(tr '\\0' '\\n' < \"$f\" 2>/dev/null) || continue",
		`case "$n$e$n" in *"\${n}${MARKER_ENV}=${marker}\${n}"*) ;; *) continue ;; esac`,
		'p=${f#/proc/}; kill -9 "${p%/environ}" 2>/dev/null',
		"done; true",
	].join("\n");

export type ExecOptions = {
	cmd: string;
	cwd?: string;
	env?: Record<string, string>;
	user: string;
	timeoutMs: number;
	onStdout?: (text: string) => void;
	onStderr?: (text: string) => void;
	signal?: AbortSignal;
	// Receives the kill started by an abort, so a closing session can wait
	// for it.
	onKill?: (kill: Promise<void>) => void;
};

export const validateEnv = (env: unknown): Record<string, string> => {
	if (env === undefined || env === null) return {};
	if (typeof env !== "object" || Array.isArray(env)) {
		throw new FileError("env must be an object");
	}
	const entries = Object.entries(env as Record<string, unknown>);
	if (entries.length > 200)
		throw new FileError("Too many environment variables");
	for (const [key, value] of entries) {
		if (
			!ENV_KEY.test(key) ||
			typeof value !== "string" ||
			/[\r\n\0]/.test(value)
		) {
			throw new FileError(`Invalid environment variable: ${key}`);
		}
	}
	return env as Record<string, string>;
};

// Runs a command in the sandbox through the docker CLI. Env goes through an
// fd so values never show up in a process list.
export const execScript = (
	containerId: string,
	options: Pick<ExecOptions, "cmd" | "cwd" | "env" | "user">,
	marker: string,
) => {
	const delimiter = `PANARA_CLOUD_ENV_${randomUUID().replaceAll("-", "")}`;
	const container = quote(containerId);
	return [
		[
			"docker exec --env-file /dev/fd/3",
			...(options.cwd ? [`-w ${quote(options.cwd)}`] : []),
			`-u ${quote(options.user)}`,
			container,
			`sh -c ${quote(options.cmd)}`,
			`</dev/null 3<<'${delimiter}'`,
		].join(" "),
		...Object.entries(options.env ?? {}).map(([k, v]) => `${k}=${v}`),
		`${MARKER_ENV}=${marker}`,
		delimiter,
		"c=$?",
		`if [ "$c" -ne 0 ] && [ "$(docker container inspect -f '{{.State.Running}}' ${container} 2>/dev/null)" != true ]; then echo ${GONE_TOKEN} >&2; fi`,
		'exit "$c"',
	].join("\n");
};

export type ExecResult = {
	stdout: string;
	stderr: string;
	exitCode: number | null;
	timedOut: boolean;
	truncated: boolean;
	containerGone: boolean;
};

export const execInSandbox = async (
	conn: LiveConnection,
	containerId: string,
	options: ExecOptions,
): Promise<ExecResult> => {
	const marker = randomUUID();
	const proc = await conn.spawn(execScript(containerId, options, marker));
	const out: Buffer[] = [];
	const err: Buffer[] = [];
	let bytes = 0;
	let truncated = false;
	const capture =
		(into: Buffer[], emit?: (text: string) => void) => (data: Buffer) => {
			const text = data.toString("utf8").replace(`${GONE_TOKEN}\n`, "");
			if (text) emit?.(text);
			if (bytes >= MAX_EXEC_OUTPUT) {
				truncated = true;
				return;
			}
			into.push(data.subarray(0, MAX_EXEC_OUTPUT - bytes));
			bytes += data.length;
		};
	proc.on("stdout", capture(out, options.onStdout));
	proc.on("stderr", capture(err, options.onStderr));
	let timedOut = false;
	const kill = async () => {
		await conn
			.run(
				`docker exec -u ${quote(options.user)} -e ${MARKER_ENV}=kill-${marker} ${quote(containerId)} sh -c ${quote(killScript(marker))}`,
			)
			.catch(() => {});
		setTimeout(() => proc.kill(), KILL_GRACE_MS).unref();
	};
	const timer = setTimeout(() => {
		timedOut = true;
		void kill();
	}, options.timeoutMs);
	const onAbort = () => {
		const killing = kill();
		options.onKill?.(killing);
	};
	options.signal?.addEventListener("abort", onAbort, { once: true });
	// Aborted while the exec was being spawned: the listener came too late.
	if (options.signal?.aborted) onAbort();
	const code = await new Promise<number | null>((resolve) => {
		proc.once("exit", resolve);
		proc.end();
	});
	clearTimeout(timer);
	options.signal?.removeEventListener("abort", onAbort);
	const stderr = Buffer.concat(err).toString("utf8");
	return {
		stdout: Buffer.concat(out).toString("utf8"),
		stderr: stderr.replace(`${GONE_TOKEN}\n`, ""),
		exitCode: timedOut ? TIMEOUT_EXIT_CODE : code,
		timedOut,
		truncated,
		containerGone: stderr.includes(GONE_TOKEN),
	};
};

export const writeSandboxFile = async (
	conn: LiveConnection,
	containerId: string,
	user: string,
	input: { path: string; content: Buffer; mode?: number },
) => {
	if (input.content.length > MAX_FILE_BYTES) {
		throw new FileError(`File exceeds the ${MAX_FILE_BYTES} byte limit`);
	}
	const dir = posix.dirname(input.path);
	const name = posix.basename(input.path);
	if (!name) throw new FileError("Path must point to a file");
	const run = connRunner(conn);
	const mkdir = await run(
		`docker exec -u ${quote(user)} ${quote(containerId)} sh -c ${quote(withActivity(`mkdir -p ${quote(dir)}`))}`,
	);
	if (mkdir.code !== 0) {
		throw new FileError(
			mkdir.output.trim() || `Unable to create directory ${dir}`,
		);
	}
	const tar = packEntry({
		name,
		type: "file",
		content: input.content,
		mode: input.mode,
		...parseUser(user),
	});
	const copy = await run(
		copyTarCommand(containerId, dir),
		tar.toString("base64"),
	);
	if (copy.code !== 0)
		throw new FileError(copy.output.trim() || "Write failed");
	return { path: input.path, size: input.content.length };
};

const decodeContent = (content: unknown, encoding: unknown) => {
	if (typeof content !== "string")
		throw new FileError("content must be a string");
	return encoding === "base64"
		? Buffer.from(content, "base64")
		: Buffer.from(content, "utf8");
};

const execTimeout = (value: unknown) => {
	if (value === undefined) return DEFAULT_EXEC_TIMEOUT_MS;
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1000 || n > MAX_EXEC_TIMEOUT_MS) {
		throw new FileError(
			`timeoutMs must be between 1000 and ${MAX_EXEC_TIMEOUT_MS}`,
		);
	}
	return n;
};

// Exec and file operations on a running sandbox. One command runs at a
// time.
export const startSandbox = async (
	ctx: SessionContext,
): Promise<SessionHandler> => {
	const extra = ctx.redeemed.extra;
	if (extra.type !== "sandbox") throw new Error("Not a sandbox session");
	const { containerId, user, workdir } = extra;
	const sessionId = ctx.redeemed.sessionId;
	const abort = new AbortController();
	const kills = new Set<Promise<void>>();
	let queue = Promise.resolve();
	let queued = 0;
	let queuedBytes = 0;

	const touch = async () => {
		const touched = await ctx.services.touchSandbox(sessionId);
		if (typeof touched === "string") throw new FileError(touched);
		if (!touched) {
			ctx.close(
				CLOSE.ended,
				"Session ended: the sandbox stopped or access was revoked",
			);
			throw new FileError(
				"Session ended: the sandbox stopped or access was revoked",
			);
		}
	};
	const gone = async () => {
		await ctx.services.sandboxGone(sessionId).catch(() => {});
		ctx.close(CLOSE.ended, "Sandbox container is gone");
	};

	const handle = async (
		id: string,
		op: string,
		payload: Record<string, unknown>,
	) => {
		if (abort.signal.aborted) throw new FileError("Session closed");
		await touch();
		switch (op) {
			case "exec": {
				if (
					typeof payload.cmd !== "string" ||
					!payload.cmd ||
					payload.cmd.length > 65_536
				) {
					throw new FileError("cmd must be a non-empty string");
				}
				const result = await execInSandbox(ctx.conn, containerId, {
					cmd: withActivity(payload.cmd),
					cwd: payload.cwd === undefined ? workdir : normalizePath(payload.cwd),
					env: validateEnv(payload.env),
					user,
					timeoutMs: execTimeout(payload.timeoutMs),
					onStdout: (data) => ctx.send({ type: "stdout", id, data }),
					onStderr: (data) => ctx.send({ type: "stderr", id, data }),
					signal: abort.signal,
					onKill: (killing) => {
						kills.add(killing);
						void killing.finally(() => kills.delete(killing));
					},
				});
				ctx.send({
					type: "exit",
					id,
					code: result.exitCode,
					timedOut: result.timedOut,
					truncated: result.truncated,
				});
				if (result.containerGone) await gone();
				return;
			}
			case "writeFile": {
				const mode =
					payload.mode === undefined ? undefined : Number(payload.mode);
				if (
					mode !== undefined &&
					(!Number.isInteger(mode) || mode < 0 || mode > 0o7777)
				) {
					throw new FileError("Invalid mode");
				}
				const data = await writeSandboxFile(ctx.conn, containerId, user, {
					path: normalizePath(payload.path),
					content: decodeContent(payload.content, payload.encoding),
					mode,
				});
				ctx.send({ type: "result", id, ok: true, data });
				return;
			}
			case "readFile": {
				const file = await readContainerFile(
					ctx.conn,
					containerId,
					normalizePath(payload.path),
					{ maxBytes: MAX_FILE_BYTES },
				);
				const data =
					payload.encoding === "base64" && file.encoding === "utf8"
						? {
								...file,
								encoding: "base64",
								content: Buffer.from(file.content).toString("base64"),
							}
						: file;
				ctx.send({ type: "result", id, ok: true, data });
				return;
			}
			case "listFiles": {
				const path =
					payload.path === undefined ? workdir : normalizePath(payload.path);
				const data = await listContainerDir(ctx.conn, containerId, path, user);
				ctx.send({ type: "result", id, ok: true, data });
				return;
			}
			default:
				throw new FileError(`Unknown operation: ${op}`);
		}
	};

	return {
		onMessage: (message) => {
			if (message.type !== "request") return;
			// Requests wait while an exec runs for up to ten minutes; without a
			// bound, a client could queue file writes until the agent runs out
			// of memory.
			const bytes = requestBytes(message.payload);
			if (queued >= MAX_QUEUED || queuedBytes + bytes > MAX_QUEUED_BYTES) {
				ctx.send({
					type: "result",
					id: message.id,
					ok: false,
					error: "Busy: wait for earlier requests to finish",
				});
				return;
			}
			queued += 1;
			queuedBytes += bytes;
			queue = queue.then(() =>
				handle(message.id, message.op, message.payload)
					.catch((error) =>
						ctx.send({
							type: "result",
							id: message.id,
							ok: false,
							error: errorMessage(error),
						}),
					)
					.finally(() => {
						queued -= 1;
						queuedBytes -= bytes;
					}),
			);
		},
		dispose: async () => {
			abort.abort();
			await Promise.allSettled([...kills]);
		},
	};
};
