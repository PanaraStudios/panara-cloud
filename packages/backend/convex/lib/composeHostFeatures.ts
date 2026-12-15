import { ConvexError } from "convex/values";
import { parseYaml, YamlLimitError } from "./boundedYaml";
import { composePolicyProblems, panelVolumeProblems } from "./composePolicy";

// No directory is the service's own here: every bind, relative or not, and
// every host file (env_file, configs, include, extends, ...) counts as
// reaching the host. The agent's deploy-time check is the same policy with
// the service's real directory (apps/agent/src/compose/policy.ts).
const NOWHERE = {
	base: "/panara-cloud-step-up/none",
	relativeTo: ["/panara-cloud-step-up/project"],
};

// What a compose file asks of the host, as the agent's policy names it:
// merge keys resolved, `${...}` in any host-relevant field counted.
export const composeHostFeatures = (
	content: string,
	ownedHosts: string[] = [],
): Set<string> => {
	let spec: unknown;
	try {
		spec = parseYaml(content, { merge: true });
	} catch {
		return new Set(["unreadable compose file"]);
	}
	if (spec === null || spec === undefined) return new Set();
	if (typeof spec !== "object" || Array.isArray(spec)) {
		return new Set(["unreadable compose file"]);
	}
	return new Set(composePolicyProblems(spec, { ...NOWHERE, ownedHosts }));
};

// Host features `next` has that `previous` didn't.
export const addedHostFeatures = (
	previous: string,
	next: string,
	ownedHosts: string[] = [],
): string[] => {
	const before = composeHostFeatures(previous, ownedHosts);
	return [...composeHostFeatures(next, ownedHosts)].filter(
		(feature) => !before.has(feature),
	);
};

// The panel's own volumes a compose file uses (refused outright, see
// panelVolumeProblems). A file past the parser's limits is refused here too,
// with the reason: no deploy could read it either.
export const composePanelVolumes = (content: string): string[] => {
	try {
		const spec: unknown = parseYaml(content, { merge: true });
		return spec && typeof spec === "object" && !Array.isArray(spec)
			? panelVolumeProblems(spec)
			: [];
	} catch (error) {
		if (error instanceof YamlLimitError) throw new ConvexError(error.message);
		return [];
	}
};
