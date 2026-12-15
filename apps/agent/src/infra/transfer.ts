// Moving a service's data between hosts. Each copy streams a tar from a
// command on the source host into a command on the target host through the
// agent, so the hosts never need to reach each other.
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { Client, type ClientChannel } from "ssh2";
import type { JobTarget } from "../handlers/types";
import { hostKeyCheck } from "../host/hostKey";
import { groupStopper } from "../host/local";
import { connectSettings } from "../host/ssh";
import type { Host } from "../host/types";
import { PANARA_CLOUD_LABEL } from "../lib/constants";
import { quote } from "../lib/shell";
import { DOCKER_PREAMBLE, SUDO_PREAMBLE } from "./shell";

const HELPER_IMAGE = "alpine:latest";
const PROGRESS_STEP = 64 * 1024 * 1024;
const MAX_ERROR_CHARS = 2_000;

export type TransferLog = { line: (text: string) => void };

type ProcessStream = {
	stdin: Writable;
	stdout: Readable;
	stderr: Readable;
	exit: Promise<number>;
	close: () => void;
};

const withPreamble = (command: string) =>
	`${SUDO_PREAMBLE}\n${DOCKER_PREAMBLE}\n${command}`;

// Its own process group, so closing it also stops the commands bash
// started; they would otherwise hold the pipes open until they exit, and one
// that ignores TERM never would.
const localStream = (script: string): ProcessStream => {
	const child = spawn("bash", ["-c", script], {
		stdio: ["pipe", "pipe", "pipe"],
		detached: true,
	});
	const exit = new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code) => resolve(code ?? 1));
	});
	return {
		stdin: child.stdin,
		stdout: child.stdout,
		stderr: child.stderr,
		exit,
		close: groupStopper(child),
	};
};

const sshStream = async (
	target: Extract<JobTarget, { type: "ssh" }>,
	script: string,
): Promise<ProcessStream> => {
	const check = hostKeyCheck(target);
	const connection = new Client();
	await new Promise<void>((ready, failed) => {
		connection
			.once("ready", ready)
			.once("error", (error) => {
				connection.end();
				failed(check.error(error));
			})
			.connect(connectSettings(target, check.verifier));
	});
	const channel = await new Promise<ClientChannel>((opened, failed) => {
		connection.exec(`bash -c ${quote(script)}`, (error, stream) => {
			if (!error) return opened(stream);
			connection.end();
			failed(error);
		});
	});
	// The exit status comes before the channel closes, and may not come at all.
	let status = 1;
	channel.once("exit", (code: number | null) => {
		status = code ?? 1;
	});
	const exit = new Promise<number>((done) => {
		channel.once("close", () => {
			connection.end();
			done(status);
		});
	});
	return {
		stdin: channel,
		stdout: channel,
		stderr: channel.stderr,
		exit,
		close: () => {
			channel.close();
			connection.end();
		},
	};
};

// Host.exec carries text only; a transfer needs a binary pipe, so each side
// gets a process or an SSH channel of its own, opened from the job target.
export const openProcessStream = async (
	target: JobTarget,
	command: string,
): Promise<ProcessStream> => {
	const script = withPreamble(command);
	return target.type === "local"
		? localStream(script)
		: sshStream(target, script);
};

const collect = (stream: Readable) => {
	let text = "";
	stream.on("data", (chunk: Buffer) => {
		if (text.length < MAX_ERROR_CHARS) text += chunk.toString("utf8");
	});
	return () => text.trim().slice(0, MAX_ERROR_CHARS);
};

type Side = { target: JobTarget; command: string };

// Streams the source command's stdout into the target command's stdin and
// resolves with the bytes moved. A failure on either side, or the signal,
// stops both.
export const pipeBetweenHosts = async ({
	source,
	target,
	onProgress,
	signal,
}: {
	source: Side;
	target: Side;
	onProgress?: (bytes: number) => void;
	signal?: AbortSignal;
}): Promise<number> => {
	if (signal?.aborted) throw new Error("Cancelled");
	const writer = await openProcessStream(target.target, target.command);
	const writerErrors = collect(writer.stderr);
	// Nobody reads the writer's output; it must not fill up and block it.
	writer.stdout.resume();
	// A writer that exits early breaks the pipe; its exit code says why.
	writer.stdin.on("error", () => {});
	const reader = await openProcessStream(source.target, source.command).catch(
		(error: unknown) => {
			writer.close();
			throw error;
		},
	);
	const readerErrors = collect(reader.stderr);
	let moved = 0;
	reader.stdout.on("data", (chunk: Buffer) => {
		moved += chunk.length;
		onProgress?.(moved);
	});
	reader.stdout.on("error", () => {});
	reader.stdout.pipe(writer.stdin);
	const stopBoth = () => {
		reader.close();
		writer.close();
	};
	signal?.addEventListener("abort", stopBoth, { once: true });
	// A side that failed leaves the other waiting on the pipe: close it.
	const exitOf = (side: ProcessStream, other: ProcessStream) =>
		side.exit.then((code) => {
			if (code !== 0) other.close();
			return code;
		});
	try {
		const [readerCode, writerCode] = await Promise.all([
			exitOf(reader, writer),
			exitOf(writer, reader),
		]);
		if (signal?.aborted) throw new Error("Cancelled");
		const failures = (
			[
				["source", readerCode, readerErrors],
				["target", writerCode, writerErrors],
			] as const
		)
			.filter(([, code]) => code !== 0)
			.map(
				([side, code, errors]) =>
					`${side} exited with code ${code}: ${errors()}`,
			);
		if (failures.length > 0) throw new Error(failures.join("\n"));
		return moved;
	} finally {
		signal?.removeEventListener("abort", stopBoth);
	}
};

const label = quote(`${PANARA_CLOUD_LABEL}=true`);

export const volumeExportCommand = (volume: string) =>
	`$DOCKER run --rm --label ${label} -v ${quote(`${volume}:/data:ro`)} ${HELPER_IMAGE} tar -czf - --numeric-owner -C /data .`;

export const volumeImportCommand = (volume: string) =>
	`$DOCKER volume create ${quote(volume)} >/dev/null && $DOCKER run --rm -i --label ${label} -v ${quote(`${volume}:/data`)} ${HELPER_IMAGE} tar -xzf - --numeric-owner -C /data`;

// Bind mounts and service directories are often root-owned, hence $SUDO.
export const directoryExportCommand = (directory: string) =>
	`$SUDO tar -czf - --numeric-owner -C ${quote(directory)} .`;

export const directoryImportCommand = (directory: string) =>
	`$SUDO mkdir -p ${quote(directory)} && $SUDO tar -xzf - --numeric-owner -C ${quote(directory)}`;

// [unit, bytes in one, decimals]; a unit is used below 1024 of it.
const UNITS = [
	["KiB", 1024, 1],
	["MiB", 1024 ** 2, 1],
	["GiB", 1024 ** 3, 2],
] as const;

export const formatBytes = (bytes: number) => {
	const [unit, size, decimals] =
		UNITS.find(([, size]) => bytes < size * 1024) ?? UNITS[2];
	return `${(bytes / size).toFixed(decimals)} ${unit}`;
};

const runChecked = async (host: Host, command: string, signal?: AbortSignal) =>
	host.exec(withPreamble(command), { signal });

export const volumeExists = async (host: Host, volume: string) =>
	(
		await runChecked(
			host,
			`$DOCKER volume inspect ${quote(volume)} >/dev/null 2>&1`,
		)
	).code === 0;

export const directoryExists = async (host: Host, directory: string) =>
	(await runChecked(host, `$SUDO test -d ${quote(directory)}`)).code === 0;

// Pulled up front so pull progress never mixes into a data stream.
export const ensureHelperImage = async (host: Host, signal?: AbortSignal) => {
	const result = await runChecked(
		host,
		`$DOCKER image inspect ${HELPER_IMAGE} >/dev/null 2>&1 || $DOCKER pull -q ${HELPER_IMAGE} >/dev/null`,
		signal,
	);
	if (result.code !== 0) {
		throw new Error(
			`Could not pull ${HELPER_IMAGE} on ${host.label}: ${result.output.trim()}`,
		);
	}
};

// Compose projects create volumes Panara Cloud has no mount rows for.
export const listComposeVolumes = async (
	host: Host,
	appName: string,
): Promise<string[]> => {
	const project = quote(appName);
	const result = await runChecked(
		host,
		`$DOCKER volume ls -q --filter label=com.docker.compose.project=${project}; $DOCKER volume ls -q --filter label=com.docker.stack.namespace=${project}`,
	);
	return [
		...new Set(
			result.output
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(line)),
		),
	];
};

export type TransferEndpoint = { target: JobTarget; host: Host };

export type DataPlan = {
	volumes: string[];
	directories: string[];
	// Renames on the target, for copying between names on one host.
	renameVolume?: (name: string) => string;
	renameDirectory?: (path: string) => string;
};

const copy = async (
	what: string,
	source: { target: JobTarget; command: string },
	target: { target: JobTarget; command: string },
	log: TransferLog,
	signal?: AbortSignal,
) => {
	let lastReport = 0;
	const bytes = await pipeBetweenHosts({
		source,
		target,
		signal,
		onProgress: (moved) => {
			if (moved - lastReport < PROGRESS_STEP) return;
			lastReport = moved;
			log.line(`  ${what}: ${formatBytes(moved)} transferred`);
		},
	});
	log.line(`  ${what}: done (${formatBytes(bytes)} compressed)`);
	return bytes;
};

// Copies the listed volumes and directories from source to target. Missing
// ones are skipped with a note; returns what was actually copied.
export const copyServiceData = async (
	source: TransferEndpoint,
	target: TransferEndpoint,
	plan: DataPlan,
	log: TransferLog,
	signal?: AbortSignal,
): Promise<{ volumes: string[]; directories: string[] }> => {
	const volumes: string[] = [];
	for (const volume of plan.volumes) {
		if (await volumeExists(source.host, volume)) volumes.push(volume);
		else
			log.line(`Skipping volume ${volume}: not found on ${source.host.label}`);
	}
	const directories: string[] = [];
	for (const directory of plan.directories) {
		if (await directoryExists(source.host, directory)) {
			directories.push(directory);
		} else {
			log.line(`Skipping ${directory}: not found on ${source.host.label}`);
		}
	}
	log.line(
		`Copying ${volumes.length} volume(s) and ${directories.length} director${directories.length === 1 ? "y" : "ies"}`,
	);
	if (volumes.length > 0) {
		await ensureHelperImage(source.host, signal);
		await ensureHelperImage(target.host, signal);
	}
	for (const volume of volumes) {
		const destination = plan.renameVolume?.(volume) ?? volume;
		log.line(`Copying volume ${volume}`);
		await copy(
			volume,
			{ target: source.target, command: volumeExportCommand(volume) },
			{ target: target.target, command: volumeImportCommand(destination) },
			log,
			signal,
		);
	}
	for (const directory of directories) {
		const destination = plan.renameDirectory?.(directory) ?? directory;
		log.line(`Copying ${directory}`);
		await copy(
			directory,
			{ target: source.target, command: directoryExportCommand(directory) },
			{ target: target.target, command: directoryImportCommand(destination) },
			log,
			signal,
		);
	}
	return { volumes, directories };
};

export const removeVolumesOnHost = async (
	host: Host,
	volumes: string[],
	log: TransferLog,
) => {
	for (const volume of volumes) {
		const result = await runChecked(
			host,
			`$DOCKER volume rm --force ${quote(volume)}`,
		);
		log.line(
			result.code === 0
				? `Removed volume ${volume}`
				: `Could not remove volume ${volume}: ${result.output.trim()}`,
		);
	}
};
