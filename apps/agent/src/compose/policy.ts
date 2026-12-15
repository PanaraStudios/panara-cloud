import {
	ADMIN_ONLY,
	commandPolicyProblem,
	composePolicyProblems,
	GLOBAL_SWITCHES,
	GLOBAL_VALUED,
	panelVolumeProblems,
	sharedNetworkNames,
	takenNameProblem,
	type UntrustedScope,
	untrustedCommandProblem,
} from "../../../../packages/backend/convex/lib/composePolicy";
import { quote } from "../lib/shell";
import type { ComposeSpec } from "./transforms";

export {
	composeHostPaths,
	composePolicyProblems,
	STACK_COMMAND_REFUSED,
	sharedNetworkNames,
	type UntrustedScope,
	untrustedCommandProblem,
} from "../../../../packages/backend/convex/lib/composePolicy";

// Compose settings that reach the host itself (privileged containers, host
// namespaces, host paths, Docker socket, raw Traefik routers for domains the
// service doesn't own) are honoured only for the instance admin's deploys;
// the backend marks those jobs `trusted`.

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

// api.compose.agent.takenNames: which of these names belong to someone else.
export type TakenNames = (names: string[]) => Promise<string[]>;

// Who holds a name is the backend's to tell, so the agent asks it about
// every name the resolved file's containers would answer to on a network
// other projects share. A file with such names is refused when there is
// no one to ask.
export const assertSharedNamesFree = async (
	spec: ComposeSpec,
	appName: string,
	takenNames: TakenNames | undefined,
) => {
	const names = sharedNetworkNames(spec, appName);
	if (names.length === 0) return;
	if (!takenNames) {
		throw new Error(
			"Could not check the names this compose file takes on the shared network",
		);
	}
	const taken = new Set(
		(await takenNames([...new Set(names.map(({ name }) => name))])).map(
			(name) => name.toLowerCase(),
		),
	);
	const problems = names.flatMap((entry) =>
		taken.has(entry.name.toLowerCase())
			? [`${entry.where}: ${takenNameProblem(entry)}`]
			: [],
	);
	if (problems.length) {
		throw new Error(
			`These names belong to another service on this server:\n- ${problems.join("\n- ")}`,
		);
	}
};

export const assertCommandPolicy = (command: string) => {
	const problem = commandPolicyProblem(command);
	if (problem) throw new Error(problem);
};

// Rewrites an untrusted custom command so every `docker compose` part acts on
// the service's own project and the checked resolved file; flags choosing
// other files or projects are refused. The policy is checked here because
// the words are handed to bash unquoted.
export const bindCommandToProject = (
	command: string,
	appName: string,
	file: string,
): string => {
	const problem = untrustedCommandProblem(command);
	if (problem) throw new Error(problem);
	return command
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
};
