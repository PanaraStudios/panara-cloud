import { posix } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Host } from "../host/types";
import { quote } from "../lib/shell";
import { hasCommand, ifThen, lines, section } from "./script";
import { keyValues, runScript, splitSections } from "./shell";

export type GpuStatus = {
	driverInstalled: boolean;
	driverVersion?: string;
	gpuModel?: string;
	memoryInfo?: string;
	availableGPUs: number;
	runtimeInstalled: boolean;
	runtimeConfigured: boolean;
	cudaSupport: boolean;
	cudaVersion?: string;
	swarmEnabled: boolean;
	gpuResources: number;
};

type Log = { line: (text: string) => void };

const DAEMON_JSON = "/etc/docker/daemon.json";
const RUNTIME_CONFIG = "/etc/nvidia-container-runtime/config.toml";

const report = (name: string, command: string) =>
	`echo "${name}=$(${command})"`;

const queryGpus = (fields: string) =>
	`nvidia-smi --query-gpu=${fields} --format=csv,noheader 2>/dev/null`;

// Every probe tolerates missing binaries (no driver, no Docker swarm) so a
// host without a GPU reports a clean "nothing installed" status.
const STATUS_SCRIPT = lines([
	section("driver"),
	...ifThen(hasCommand("nvidia-smi"), [
		report("version", `${queryGpus("driver_version")} | head -n1`),
		report("count", `${queryGpus("gpu_name")} | grep -c .`),
		report("info", `${queryGpus("gpu_name,memory.total")} | head -n1`),
		report(
			"cuda",
			"nvidia-smi -q 2>/dev/null | grep 'CUDA Version' | head -n1 | sed 's/.*: *//'",
		),
	]),
	section("runtime"),
	report("binary", "command -v nvidia-container-runtime 2>/dev/null"),
	report("runtimes", "$DOCKER info --format '{{json .Runtimes}}' 2>/dev/null"),
	report("default", "$DOCKER info --format '{{.DefaultRuntime}}' 2>/dev/null"),
	section("swarm"),
	report("node", "$DOCKER info --format '{{.Swarm.NodeID}}' 2>/dev/null"),
	report(
		"resources",
		"$DOCKER node inspect self --format '{{json .Description.Resources.GenericResources}}' 2>/dev/null",
	),
	"true",
]);

const parseJson = (text: string | undefined): unknown => {
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const filled = (text: string | undefined) => text?.trim() || undefined;

type GenericResource = {
	DiscreteResourceSpec?: { Kind?: string; Value?: number };
};

// How many GPUs Swarm offers as generic resources on this node.
const swarmGpus = (resources: unknown) => {
	if (!Array.isArray(resources)) return 0;
	const gpu = (resources as GenericResource[]).find(
		(resource) => resource.DiscreteResourceSpec?.Kind?.toLowerCase() === "gpu",
	);
	return Number(gpu?.DiscreteResourceSpec?.Value) || 0;
};

export const parseGpuStatus = (
	output: string,
): GpuStatus & { nodeId: string } => {
	const sections = splitSections(output);
	const driver = keyValues(sections.driver);
	const runtime = keyValues(sections.runtime);
	const swarm = keyValues(sections.swarm);
	const driverVersion = filled(driver.version);
	// Without a driver, whatever else nvidia-smi said is not believed.
	const fromDriver = <T>(value: T, otherwise: T) =>
		driverVersion ? value : otherwise;
	const [gpuModel, memoryInfo] = (driver.info ?? "").split(",").map(filled);
	const cudaVersion = driver.cuda?.match(/[\d.]+/)?.[0];
	const runtimes = parseJson(runtime.runtimes);
	const nvidiaRuntime =
		typeof runtimes === "object" && runtimes !== null && "nvidia" in runtimes;
	const gpuResources = swarmGpus(parseJson(swarm.resources));
	return {
		driverInstalled: driverVersion !== undefined,
		driverVersion,
		gpuModel: fromDriver(gpuModel, undefined),
		memoryInfo: fromDriver(memoryInfo, undefined),
		availableGPUs: fromDriver(Number.parseInt(driver.count ?? "0", 10) || 0, 0),
		runtimeInstalled: Boolean(filled(runtime.binary)),
		runtimeConfigured: nvidiaRuntime && filled(runtime.default) === "nvidia",
		cudaSupport: Boolean(cudaVersion),
		cudaVersion,
		swarmEnabled: gpuResources > 0,
		gpuResources,
		nodeId: filled(swarm.node) ?? "",
	};
};

const readStatus = async (host: Host) =>
	parseGpuStatus(await runScript(host, STATUS_SCRIPT));

const withoutNode = ({
	nodeId: _,
	...status
}: GpuStatus & { nodeId: string }): GpuStatus => status;

export const checkGpuStatus = async (host: Host): Promise<GpuStatus> =>
	withoutNode(await readStatus(host));

const readDaemonConfig = (current: string | null): Record<string, unknown> => {
	if (!current?.trim()) return {};
	const parsed = parseJson(current);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`${DAEMON_JSON} is not valid JSON; fix it first`);
	}
	return parsed as Record<string, unknown>;
};

const isGpuResource = (entry: unknown) =>
	typeof entry === "string" && /^gpu=/i.test(entry);

// Adds the NVIDIA runtime and GPU resources to Docker's daemon.json while
// keeping every other setting the host already has rather than overwriting
// the file.
export const mergeDaemonConfig = (
	current: string | null,
	availableGPUs: number,
): string => {
	const config = readDaemonConfig(current);
	const runtimes =
		typeof config.runtimes === "object" && config.runtimes !== null
			? config.runtimes
			: {};
	const resources = config["node-generic-resources"];
	const otherResources = Array.isArray(resources)
		? resources.filter((entry) => !isGpuResource(entry))
		: [];
	const merged = {
		...config,
		runtimes: {
			...runtimes,
			nvidia: { path: "nvidia-container-runtime", runtimeArgs: [] },
		},
		"default-runtime": "nvidia",
		"node-generic-resources": [...otherResources, `GPU=${availableGPUs}`],
	};
	return `${JSON.stringify(merged, null, 2)}\n`;
};

const PREREQUISITES: [
	met: (status: GpuStatus & { nodeId: string }) => boolean,
	message: string,
][] = [
	[
		(status) => status.driverInstalled,
		"NVIDIA drivers are not installed. Install the NVIDIA driver on the server first.",
	],
	[
		(status) => status.runtimeInstalled,
		"NVIDIA Container Runtime is not installed. Install nvidia-container-toolkit on the server first.",
	],
	[
		(status) => status.nodeId !== "",
		"Set up the server (Docker Swarm) before enabling GPU support",
	],
];

// Throws before touching the host when the prerequisites are missing.
export const validateGpuPrerequisites = (
	status: GpuStatus & { nodeId: string },
): "configured" | "ready" => {
	const missing = PREREQUISITES.find(([met]) => !met(status));
	if (missing) throw new Error(missing[1]);
	return status.swarmEnabled && status.runtimeConfigured
		? "configured"
		: "ready";
};

const runtimeSteps = [
	`$SUDO mkdir -p ${quote(posix.dirname(RUNTIME_CONFIG))}`,
	`$SUDO touch ${quote(RUNTIME_CONFIG)}`,
	`$SUDO sed -i '/swarm-resource/d' ${quote(RUNTIME_CONFIG)}`,
	`echo 'swarm-resource = "DOCKER_RESOURCE_GPU"' | $SUDO tee -a ${quote(RUNTIME_CONFIG)} >/dev/null`,
	"$SUDO systemctl daemon-reload",
	"$SUDO systemctl restart docker",
];

// GPU support: NVIDIA as Docker's default runtime, the GPUs as
// Swarm generic resources, and a gpu=true node label.
export const setupGpu = async (
	host: Host,
	log: Log,
	options: { restartWaitMs?: number } = {},
): Promise<GpuStatus> => {
	const restartWaitMs = options.restartWaitMs ?? 10_000;
	const initial = await readStatus(host);
	if (validateGpuPrerequisites(initial) === "configured") {
		log.line("GPU support is already configured ✅");
		return withoutNode(initial);
	}
	log.line(
		`Found ${initial.availableGPUs} GPU(s), driver ${initial.driverVersion}`,
	);
	const daemon = await host.readFile(DAEMON_JSON);
	await host.writeFile(
		DAEMON_JSON,
		mergeDaemonConfig(daemon, initial.availableGPUs),
	);
	log.line(`Updated ${DAEMON_JSON}`);
	await runScript(host, runtimeSteps.join(" && "));
	log.line("Restarted Docker; waiting for it to come back");
	await sleep(restartWaitMs);
	await runScript(
		host,
		`$DOCKER node update --label-add gpu=true ${quote(initial.nodeId)} >/dev/null`,
	);
	log.line("Labelled the node gpu=true");
	await sleep(restartWaitMs / 2);
	const final = await checkGpuStatus(host);
	if (!final.swarmEnabled) {
		throw new Error("GPU support was not detected in Swarm after setup");
	}
	log.line(`GPU support enabled (${final.gpuResources} GPU resource(s)) ✅`);
	return final;
};
