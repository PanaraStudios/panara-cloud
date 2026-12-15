import type { ExecOptions, Host } from "../host/types";
import { HostCommandError } from "../host/types";
import { quote } from "../lib/shell";

// Lets scripts run privileged commands as `$SUDO ...` for both root and
// passwordless-sudo users.
export const SUDO_PREAMBLE = `SUDO=""; if [ "$(id -u)" -ne 0 ]; then SUDO="sudo -n"; fi`;

// `$DOCKER` works for root, docker-group members and sudo users alike.
export const DOCKER_PREAMBLE = `DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="$SUDO docker"`;

export const toBase64 = (content: string): string =>
	Buffer.from(content, "utf8").toString("base64");

export const fromBase64 = (value: string | undefined): string => {
	if (!value) return "";
	try {
		return Buffer.from(value, "base64").toString("utf8");
	} catch {
		return "";
	}
};

const NOISE = [
	/^\s*$/,
	/^Node\.js v\d/,
	/^\s+at /,
	/^\s*\^+\s*$/,
	/^\s*[{}[\]],?\s*$/,
	/^file:\/\/\S+:\d+$/,
	/^\s*throw /,
];

// The line of a failed command's output to report. Scripts print their reason
// last; a Node program that died of an uncaught error prints it first and
// ends with its stack and a "Node.js v24.x" banner, which says nothing.
export const failureReason = (output: string): string | null => {
	const lines = output
		.split("\n")
		.map((line) => line.trimEnd())
		.filter((line) => !NOISE.some((pattern) => pattern.test(line)));
	return lines.at(-1)?.trim() || null;
};

// Runs a script with sudo available as $SUDO and reports the last line of
// output on failure, which is where the scripts print their reason.
export const runScript = async (
	host: Host,
	script: string,
	options?: ExecOptions,
): Promise<string> => {
	const result = await host.exec(
		`${SUDO_PREAMBLE}\n${DOCKER_PREAMBLE}\n${script}`,
		options,
	);
	if (result.code !== 0) {
		const reason = failureReason(result.output);
		throw reason
			? new Error(reason)
			: new HostCommandError(script, result.code, result.output);
	}
	return result.output;
};

const SECTION_MARKER = /^<<(\w+)$/;

// Scripts print `<<name` markers so one round trip can return several lists.
// Blank lines and anything before the first marker are dropped; a name
// printed again starts its list over.
export const splitSections = (output: string): Record<string, string[]> => {
	const sections: Record<string, string[]> = {};
	let open: string[] | null = null;
	for (const line of output.split("\n")) {
		const name = SECTION_MARKER.exec(line)?.[1];
		if (name) {
			open = [];
			sections[name] = open;
		} else if (open && line.trim()) {
			open.push(line);
		}
	}
	return sections;
};

export const keyValues = (
	lines: string[] | undefined,
): Record<string, string> =>
	Object.fromEntries(
		(lines ?? []).map((line) => {
			const index = line.indexOf("=");
			return index === -1
				? [line, ""]
				: [line.slice(0, index), line.slice(index + 1)];
		}),
	);

// Host.writeFile handles sudo for writes; removals need the same fallback.
export const removeHostPath = async (
	host: Host,
	path: string,
	options: { recursive?: boolean } = {},
): Promise<void> => {
	const rm = `rm -${options.recursive ? "rf" : "f"} ${quote(path)}`;
	await host.run(`${rm} 2>/dev/null || sudo -n ${rm}`);
};
