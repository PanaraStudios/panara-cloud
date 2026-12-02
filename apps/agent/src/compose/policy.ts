import {
	composePolicyProblems,
	panelVolumeProblems,
	type UntrustedScope,
} from "../../../../packages/backend/convex/lib/composePolicy";
import { quote } from "../lib/shell";
import type { ComposeSpec } from "./transforms";

export {
	composeHostPaths,
	composePolicyProblems,
	type UntrustedScope,
} from "../../../../packages/backend/convex/lib/composePolicy";

// Compose settings that reach the host itself (privileged containers, host
// namespaces, host paths, Docker socket, raw Traefik routers for domains the
// service doesn't own) are honoured only for the instance admin's deploys;
// the backend marks those jobs `trusted`.

const ADMIN_ONLY =
	"is only available to the instance administrator on the panel's organization";

// The panel's own volumes: refused for every deploy, trusted or not.
export const assertNoPanelVolumes = (spec: ComposeSpec) => {
	const problems = panelVolumeProblems(spec);
	if (problems.length) {
		throw new Error(
			`No service can mount the panel's own volumes:\n- ${problems.join("\n- ")}`,
		);
	}
};

export const assertComposePolicy = (
	spec: ComposeSpec,
	scope: UntrustedScope,
) => {
	const problems = composePolicyProblems(spec, scope);
	if (problems.length) {
		throw new Error(
			`These compose settings reach the host and ${ADMIN_ONLY}:\n- ${problems.join("\n- ")}`,
		);
	}
};

const COMPOSE_SUBCOMMANDS = new Set([
	"build",
	"config",
	"create",
	"down",
	"kill",
	"logs",
	"pause",
	"ps",
	"pull",
	"restart",
	"rm",
	"start",
	"stop",
	"unpause",
	"up",
]);
const VALUED_FLAGS = new Set([
	"-p",
	"--project-name",
	"-f",
	"--file",
	"--env-file",
	"--profile",
	"--ansi",
	"--parallel",
	"--progress",
	"-c",
	"--compose-file",
]);
const HOST_FLAGS =
	/^(-v|--volume|--privileged|--cap-add|--device|--security-opt|--pid|--ipc|--network|--project-directory|--mount)(=|$)/;

// Custom commands (already through sanitizeCommand, without the leading
// `docker`) may only run `docker compose` (or `docker stack deploy` for
// stacks) on the service's own files.
export const assertCommandPolicy = (command: string) => {
	const parts = command
		.split("&&")
		.map((part, index) =>
			(index === 0
				? part
				: part.trim().replace(/^(docker\s+compose|docker-compose)\b/, "compose")
			)
				.trim()
				.split(/\s+/),
		);
	for (const tokens of parts) {
		const [tool, ...args] = tokens;
		const stack = tool === "stack" && args[0] === "deploy";
		if (tool !== "compose" && !stack) {
			throw new Error(
				`Only "docker compose" commands are allowed; "docker ${tool}" ${ADMIN_ONLY}`,
			);
		}
		for (const arg of args) {
			if (HOST_FLAGS.test(arg)) {
				throw new Error(`The compose command flag ${arg} ${ADMIN_ONLY}`);
			}
			const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
			if (
				value.startsWith("/") ||
				value.startsWith("~") ||
				value.split("/").includes("..")
			) {
				throw new Error(
					`The compose command may only use paths inside the service's directory (got ${arg})`,
				);
			}
		}
		if (stack) continue;
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] ?? "";
			if (arg.startsWith("-")) {
				if (VALUED_FLAGS.has(arg)) i++;
				continue;
			}
			if (!COMPOSE_SUBCOMMANDS.has(arg)) {
				throw new Error(
					`"docker compose ${arg}" is not allowed in a custom command; use one of ${[...COMPOSE_SUBCOMMANDS].join(", ")}`,
				);
			}
			break;
		}
	}
};

const GLOBAL_VALUED = new Set([
	"--profile",
	"--ansi",
	"--progress",
	"--parallel",
]);
const GLOBAL_SWITCHES = new Set(["--dry-run", "--compatibility"]);

// Rewrites an untrusted custom command (already through assertCommandPolicy)
// so every `docker compose` part acts on the service's own project and the
// checked resolved file; flags choosing other files or projects are refused.
export const bindCommandToProject = (
	command: string,
	appName: string,
	file: string,
): string =>
	command
		.split("&&")
		.map((part, index) => {
			const tokens = (
				index === 0
					? part
					: part
							.trim()
							.replace(/^(docker\s+compose|docker-compose)\b/, "compose")
			)
				.trim()
				.split(/\s+/);
			const [tool, ...args] = tokens;
			if (tool !== "compose") {
				throw new Error(`Custom "docker ${tool}" commands ${ADMIN_ONLY}`);
			}
			const globals: string[] = [];
			let i = 0;
			for (; i < args.length; i++) {
				const arg = args[i] ?? "";
				if (!arg.startsWith("-")) break;
				const name = arg.split("=")[0] ?? "";
				if (GLOBAL_SWITCHES.has(arg)) globals.push(arg);
				else if (GLOBAL_VALUED.has(name)) {
					globals.push(arg);
					if (!arg.includes("=")) globals.push(args[++i] ?? "");
				} else {
					throw new Error(`The compose command flag ${name} ${ADMIN_ONLY}`);
				}
			}
			return [
				index === 0 ? "compose" : "docker compose",
				"-p",
				quote(appName),
				"-f",
				quote(file),
				...globals,
				...args.slice(i),
			].join(" ");
		})
		.join(" && ");
