import { traefikLabelProblem } from "../../../../packages/backend/convex/lib/composePolicy";
import type { Host } from "../host/types";
import { DOCKER_PREAMBLE, SUDO_PREAMBLE } from "../infra/shell";
import { HIDDEN_FROM_TRAEFIK } from "../lib/constants";
import { quote } from "../lib/shell";
import type { ComposeSpec, ComposeType } from "./transforms";

// A container carries its compose file's labels and the ones baked into its
// image, and Traefik's Docker provider reads both. The file's labels are
// checked where the file is; the image's are not in it. So a service that
// sets no Traefik labels of its own is hidden from the provider
// (HIDDEN_FROM_TRAEFIK), and for one that does, the labels its image adds
// are held to the policy of an untrusted file, in trusted deploys too:
// nobody who may deploy wrote them.

const ENABLE = "traefik.enable";
// What Traefik reads as false (Go's strconv.ParseBool).
const FALSE = new Set(["0", "f", "F", "false", "FALSE", "False"]);

type Labels = Record<string, string>;

const labelsOf = (labels: unknown): Labels => {
	if (Array.isArray(labels)) {
		return Object.fromEntries(
			labels.map((label) => {
				const text = String(label);
				const at = text.indexOf("=");
				return at === -1 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
			}),
		);
	}
	if (labels && typeof labels === "object") {
		return Object.fromEntries(
			Object.entries(labels).map(([key, value]) => [key, String(value ?? "")]),
		);
	}
	return {};
};

// Whether a container with these labels is read by the Docker provider
// (`exposedByDefault` is off). The lower-case key decides when it is there
// (see HIDDEN_FROM_TRAEFIK); any other spelling may switch it on.
const reachesTraefik = (labels: Labels) => {
	const own = labels[ENABLE];
	if (own !== undefined) return !FALSE.has(own.trim());
	return Object.keys(labels).some((key) => key.trim().toLowerCase() === ENABLE);
};

const hidden = (labels: unknown) =>
	Array.isArray(labels)
		? [
				...labels.filter((label) => String(label).split("=")[0] !== ENABLE),
				`${ENABLE}=${HIDDEN_FROM_TRAEFIK[ENABLE]}`,
			]
		: { ...(labels as object | undefined), ...HIDDEN_FROM_TRAEFIK };

// Hides from the Docker provider every service whose container labels do
// not switch Traefik on; mutates `spec`. A stack is routed by its
// `deploy.labels`, which the Swarm provider reads from the service and an
// image cannot add to, and Swarm pulls its images on the nodes, where they
// cannot be checked first: its containers are always hidden. Returns what
// to say in the log about the stack services this switched off.
export const hideFromDockerProvider = (
	spec: ComposeSpec,
	composeType: ComposeType,
): string[] => {
	const notes: string[] = [];
	for (const [name, service] of Object.entries(spec.services ?? {})) {
		if (!service || typeof service !== "object") continue;
		const reaches = reachesTraefik(labelsOf(service.labels));
		if (reaches && composeType !== "stack") continue;
		if (reaches) {
			notes.push(
				`⚠️ services.${name}: its container labels switch Traefik on, which a stack's containers may not (labels baked into the image would be read with them). They were switched off; write the Traefik labels under deploy.labels.`,
			);
		}
		service.labels = hidden(service.labels);
	}
	return notes;
};

export type LabelScope = { appName: string; ownedHosts: string[] };

const addedProblems = (
	service: string,
	image: string,
	carried: Labels,
	fromFile: Labels,
	owned: ReadonlySet<string>,
) =>
	Object.entries(carried).flatMap(([key, value]) => {
		// The file's own label replaces the image's.
		if (Object.hasOwn(fromFile, key)) return [];
		const problem = traefikLabelProblem(key, value, owned);
		return problem
			? [`services.${service}: label ${key} of image ${image} ${problem}`]
			: [];
	});

const refusal = (problems: string[], removed: boolean) =>
	new Error(
		[
			"Labels baked into an image reach Traefik together with the compose file's own, and these may not:",
			...[...new Set(problems)].map((problem) => `- ${problem}`),
			`${removed ? "The containers that carried them were removed. " : ""}Remove the labels from the image, or set the same labels in the compose file, where they replace the image's.`,
		].join("\n"),
	);

const docker = (host: Host, lines: string[]) =>
	host.exec([SUDO_PREAMBLE, DOCKER_PREAMBLE, ...lines].join("\n"));

// Before anything starts: the images of the services Traefik will read,
// as they are on the host once pulled or built. One that is not there yet
// (a pull left to `up`, a build inside a custom command) is checked on its
// container by removeMislabelledContainers.
export const assertImageLabels = async (
	host: Host,
	spec: ComposeSpec,
	scope: LabelScope,
) => {
	const owned = new Set(scope.ownedHosts.map((name) => name.toLowerCase()));
	const problems: string[] = [];
	for (const [name, service] of Object.entries(spec.services ?? {})) {
		if (!service || typeof service !== "object") continue;
		const fromFile = labelsOf(service.labels);
		if (!reachesTraefik(fromFile)) continue;
		const image =
			typeof service.image === "string" && service.image.trim()
				? service.image.trim()
				: `${scope.appName}-${name}`;
		const result = await docker(host, [
			`$DOCKER image inspect --format '{{json .Config.Labels}}' ${quote(image)} 2>/dev/null`,
		]);
		if (result.code !== 0 || !result.output.trim()) continue;
		problems.push(
			...addedProblems(
				name,
				image,
				labelsOf(JSON.parse(result.output)),
				fromFile,
				owned,
			),
		);
	}
	if (problems.length) throw refusal(problems, false);
};

// After docker compose has run: the labels the project's containers really
// carry. `up` may have pulled or built an image after it was checked, or
// one that could not be checked before; a container whose image added a
// label the policy refuses is removed, so nothing restarts it, and the
// deploy fails.
export const removeMislabelledContainers = async (
	host: Host,
	spec: ComposeSpec,
	scope: LabelScope,
) => {
	const filter = quote(`label=com.docker.compose.project=${scope.appName}`);
	const result = await docker(host, [
		`ids=$($DOCKER ps -aq --filter ${filter}) || exit 1`,
		// A container that is gone by now routes nothing.
		`[ -z "$ids" ] || $DOCKER inspect --format '{{.Id}} {{.Config.Image}} {{json .Config.Labels}}' $ids 2>/dev/null || true`,
	]);
	if (result.code !== 0) {
		throw new Error(
			`Could not read the labels of the project's containers: ${result.output.trim()}`,
		);
	}
	const owned = new Set(scope.ownedHosts.map((name) => name.toLowerCase()));
	const problems: string[] = [];
	const mislabelled: string[] = [];
	for (const line of result.output.split("\n")) {
		const [id = "", image = "", ...rest] = line.trim().split(" ");
		if (!rest.length) continue;
		const carried = labelsOf(JSON.parse(rest.join(" ")));
		if (!reachesTraefik(carried)) continue;
		const service = carried["com.docker.compose.service"] ?? "";
		const found = addedProblems(
			service,
			image,
			carried,
			labelsOf(spec.services?.[service]?.labels),
			owned,
		);
		if (!found.length) continue;
		problems.push(...found);
		mislabelled.push(id);
	}
	if (!mislabelled.length) return;
	const removal = await docker(host, [
		`$DOCKER rm -f ${mislabelled.map(quote).join(" ")}`,
	]);
	throw refusal(problems, removal.code === 0);
};
