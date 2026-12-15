import { randomBytes } from "node:crypto";
import type Dockerode from "dockerode";
import type { CreateServiceOptions, MountSettings } from "dockerode";
import { type Host, HostCommandError } from "../host";
import { BASE_PATH } from "../lib/constants";
import { allowStatus } from "../lib/dockerStatus";
import { pinnedImage } from "../lib/pinnedImage";
import { quote } from "../lib/shell";

export const VECTOR_IMAGE = "timberio/vector:0.58.0-alpine";
export const VECTOR_SERVICE_NAME = "panara-cloud-vector";
export const VECTOR_PATH = `${BASE_PATH}/vector`;

export const CADVISOR_IMAGE = "ghcr.io/google/cadvisor:v0.60.6";
export const CADVISOR_SERVICE_NAME = "panara-cloud-cadvisor";
export const CADVISOR_PORT = 4510;

// Where VECTOR_PATH and its data folder appear inside the Vector container.
const IN_VECTOR = {
	configDir: "/etc/vector",
	config: "/etc/vector/vector.yaml",
	data: "/var/lib/vector",
};

type Log = (line: string) => void;

export const redactSecrets = (text: string, secrets: string[]): string =>
	secrets
		.filter(Boolean)
		.reduce((result, secret) => result.replaceAll(secret, "[redacted]"), text);

const describeError = (error: unknown) => {
	if (error instanceof HostCommandError) {
		return error.output.trim() || error.message;
	}
	return error instanceof Error ? error.message : String(error);
};

// The SSH user may not be root; the config folder is root's.
const asRoot = (command: string) =>
	`if [ "$(id -u)" -eq 0 ]; then bash -c ${quote(command)}; else sudo bash -c ${quote(command)}; fi`;

// Printed by the validation container when the candidate file isn't in the
// folder Docker mounted, i.e. the agent and Docker see different filesystems.
const CONFIG_NOT_VISIBLE = "panara-cloud-vector-config-not-visible-to-docker";

// Checks a candidate config through the same folder mount the service gets,
// so permissions, SELinux labels and the host path are what Vector will see.
// --mount (unlike -v) fails instead of creating a missing source folder.
export const vectorValidateCommand = (
	basePath: string,
	candidateName: string,
	image: string,
) => {
	const candidate = quote(`${IN_VECTOR.configDir}/${candidateName}`);
	const check = [
		`test -f ${candidate} || { echo ${CONFIG_NOT_VISIBLE} >&2; exit 1; }`,
		`exec vector validate --skip-healthchecks --config-yaml ${candidate}`,
	].join("; ");
	return [
		"docker run --rm",
		"-v /var/run/docker.sock:/var/run/docker.sock:ro",
		`--mount ${quote(`type=bind,source=${basePath},target=${IN_VECTOR.configDir},readonly`)}`,
		`--entrypoint sh ${quote(image)}`,
		`-c ${quote(check)}`,
	].join(" ");
};

const validationFailure = (basePath: string, detail: string) =>
	detail.includes(CONFIG_NOT_VISIBLE) ||
	detail.includes("bind source path does not exist")
		? `Docker cannot see the Vector config written to ${basePath}: that folder must be the same one on the Docker host (an agent running in a container needs ${BASE_PATH} bind-mounted from the host). Details: ${detail}`
		: `Generated Vector config failed validation, not applying it: ${detail}`;

// The config goes to a candidate file first and only replaces vector.yaml
// once the Vector image accepts it, so a bad config never stops a working one.
export const syncVectorConfig = async (
	host: Host,
	configYaml: string,
	secrets: string[],
	options: { basePath?: string; validate?: boolean; signal?: AbortSignal } = {},
) => {
	const { signal, basePath = VECTOR_PATH } = options;
	const dataPath = `${basePath}/data`;
	const candidateName = `vector.yaml.candidate.${randomBytes(5).toString("hex")}`;
	const candidate = `${basePath}/${candidateName}`;
	const target = `${basePath}/vector.yaml`;
	const detail = (error: unknown) =>
		redactSecrets(describeError(error), secrets);
	const orFail = async (
		describe: (error: unknown) => string,
		run: () => Promise<unknown>,
		onError?: () => Promise<unknown>,
	) => {
		try {
			await run();
		} catch (error) {
			await onError?.();
			throw new Error(describe(error));
		}
	};

	await orFail(
		(error) => `Failed to write the Vector config: ${detail(error)}`,
		async () => {
			await host.run(
				asRoot(
					`umask 077 && mkdir -p ${quote(dataPath)} && chmod 700 ${quote(basePath)} ${quote(dataPath)}`,
				),
				{ signal },
			);
			await host.writeFile(candidate, configYaml, 0o600);
		},
	);
	if (options.validate !== false) {
		await orFail(
			(error) => validationFailure(basePath, detail(error)),
			async () => {
				const image = await pinnedImage(host.docker(), VECTOR_IMAGE);
				await host.run(
					asRoot(vectorValidateCommand(basePath, candidateName, image)),
					{ signal },
				);
			},
			() => host.exec(asRoot(`rm -f ${quote(candidate)}`)).catch(() => {}),
		);
	}
	await orFail(
		(error) => `Failed to apply the Vector config: ${detail(error)}`,
		() =>
			host.run(asRoot(`mv ${quote(candidate)} ${quote(target)}`), { signal }),
	);
	return target;
};

type Mount = [source: string, target: string, access: "ro" | "rw"];

// The single-replica, host-network service every platform agent runs as.
const managerService = (spec: {
	name: string;
	image: string;
	args: string[];
	env?: string[];
	healthCheck?: { Test: string[] };
	mounts: Mount[];
}): CreateServiceOptions => ({
	Name: spec.name,
	Labels: { "panara-cloud.managed": "true" },
	TaskTemplate: {
		ContainerSpec: {
			Image: spec.image,
			Args: spec.args,
			...(spec.env && { Env: spec.env }),
			...(spec.healthCheck && { HealthCheck: spec.healthCheck }),
			Mounts: spec.mounts.map(
				([source, target, access]): MountSettings => ({
					Type: "bind",
					Source: source,
					Target: target,
					ReadOnly: access === "ro",
				}),
			),
		},
		Networks: [{ Target: "host" }],
		Placement: { Constraints: ["node.role==manager"] },
	},
	Mode: { Replicated: { Replicas: 1 } },
});

export const vectorServiceSettings = (image: string) =>
	managerService({
		name: VECTOR_SERVICE_NAME,
		image,
		args: ["--config", IN_VECTOR.config, "--watch-config"],
		env: ["PROCFS_ROOT=/host/proc", "SYSFS_ROOT=/host/sys"],
		mounts: [
			["/var/run/docker.sock", "/var/run/docker.sock", "ro"],
			[VECTOR_PATH, IN_VECTOR.configDir, "ro"],
			[`${VECTOR_PATH}/data`, IN_VECTOR.data, "rw"],
			["/proc", "/host/proc", "ro"],
			["/sys", "/host/sys", "ro"],
		],
	});

// Container labels cAdvisor passes through, for telling apps apart.
const KEPT_LABELS = [
	"organization.id",
	"project",
	"project.id",
	"environment",
	"environment.id",
	"application",
	"application.id",
	"service",
].map((label) => `panara-cloud.${label}`);

// Vector scrapes every 30s; cAdvisor keeps nothing older than it needs.
const CADVISOR_FLAGS: Record<string, string | number | boolean> = {
	listen_ip: "127.0.0.1",
	port: CADVISOR_PORT,
	docker_only: true,
	store_container_labels: false,
	whitelisted_container_labels: KEPT_LABELS.join(","),
	housekeeping_interval: "30s",
	storage_duration: "1m0s",
	event_storage_event_limit: "default=0",
	event_storage_age_limit: "default=0",
	disable_metrics: [
		"advtcp",
		"cpu_topology",
		"cpuset",
		"hugetlb",
		"memory_numa",
		"oom_event",
		"percpu",
		"perf_event",
		"process",
		"referenced_memory",
		"resctrl",
		"sched",
		"tcp",
		"udp",
	].join(","),
};

export const cadvisorServiceSettings = (image: string) =>
	managerService({
		name: CADVISOR_SERVICE_NAME,
		image,
		args: Object.entries(CADVISOR_FLAGS).map(
			([flag, value]) => `--${flag}=${value}`,
		),
		// The image's own healthcheck asks the default port, not ours, and
		// Swarm would keep replacing the task.
		healthCheck: { Test: ["NONE"] },
		mounts: [
			["/", "/rootfs", "ro"],
			// docker.sock and containerd.sock both live in /run.
			["/run", "/run", "ro"],
			["/sys", "/sys", "ro"],
			["/var/lib/docker", "/var/lib/docker", "ro"],
		],
	});

// The parts of a container spec that need new tasks when they change. The
// config file isn't one: --watch-config picks it up. Inspect returns mounts
// with resolved sources and filled-in defaults, so only what we set counts.
const restartKey = (template: CreateServiceOptions["TaskTemplate"]) => {
	const spec = (template as { ContainerSpec?: Dockerode.ContainerSpec })
		?.ContainerSpec;
	const mounts = spec?.Mounts?.map(
		({ Target, ReadOnly }) => `${Target}:${ReadOnly ? "ro" : "rw"}`,
	);
	return JSON.stringify([spec?.Image, spec?.Args, spec?.Env, mounts]);
};

const applyService = async (
	docker: Dockerode,
	spec: CreateServiceOptions,
	log: Log,
	label: string,
) => {
	const handle = docker.getService(spec.Name ?? "");
	const current = await handle.inspect().catch(allowStatus(404));
	if (!current) {
		const created = await docker
			.createService(spec)
			.then(() => true)
			.catch(allowStatus(409));
		log(
			created
				? `${label} started`
				: `${label} service already exists, continuing`,
		);
		return;
	}
	const forced =
		(current.Spec?.TaskTemplate as { ForceUpdate?: number } | undefined)
			?.ForceUpdate ?? 0;
	const restart =
		restartKey(current.Spec?.TaskTemplate) !== restartKey(spec.TaskTemplate);
	await handle.update({
		version: Number(current.Version?.Index),
		...spec,
		TaskTemplate: {
			...spec.TaskTemplate,
			ForceUpdate: forced + (restart ? 1 : 0),
		},
	});
	log(`${label} updated`);
};

const dropService = (docker: Dockerode, name: string) =>
	docker.getService(name).remove().catch(allowStatus(404));

// SIGHUP makes Vector re-read its config: --watch-config doesn't notice a
// file replaced by rename on every kind of mount.
const signalVectorReload = async (docker: Dockerode) => {
	const tasks = await docker.listContainers({
		filters: JSON.stringify({
			label: [`com.docker.swarm.service.name=${VECTOR_SERVICE_NAME}`],
		}),
	});
	for (const { Id } of tasks) {
		await docker
			.getContainer(Id)
			.kill({ signal: "SIGHUP" })
			.catch(allowStatus(404, 409));
	}
};

export const deployCadvisorService = async (host: Host, log: Log) => {
	const docker = host.docker();
	const image = await pinnedImage(docker, CADVISOR_IMAGE);
	await applyService(docker, cadvisorServiceSettings(image), log, "cAdvisor");
};

export const removeCadvisorService = (host: Host) =>
	dropService(host.docker(), CADVISOR_SERVICE_NAME);

export const reconcileVectorAgent = async (
	host: Host,
	input: {
		configYaml: string;
		metrics: boolean;
		secrets: string[];
		signal?: AbortSignal;
	},
	log: Log,
) => {
	log("Validating and writing the Vector config");
	await syncVectorConfig(host, input.configYaml, input.secrets, {
		signal: input.signal,
	});
	const docker = host.docker();
	const image = await pinnedImage(docker, VECTOR_IMAGE);
	await applyService(docker, vectorServiceSettings(image), log, "Vector");
	await signalVectorReload(docker);
	await (input.metrics
		? deployCadvisorService(host, log)
		: removeCadvisorService(host));
};

export const removeVectorAgent = async (host: Host, log: Log) => {
	const docker = host.docker();
	// Vector still goes when cAdvisor can't.
	await dropService(docker, CADVISOR_SERVICE_NAME).catch((error) =>
		log(`Failed to remove cAdvisor: ${describeError(error)}`),
	);
	await dropService(docker, VECTOR_SERVICE_NAME);
	await host.run(asRoot(`rm -rf ${quote(VECTOR_PATH)}`));
	log("Vector agent removed");
};

export type VectorStatus = "running" | "not-running" | "stopped";

const serviceStatus = async (
	docker: Dockerode,
	name: string,
): Promise<VectorStatus> => {
	// listTasks gives [] for a service that doesn't exist; only inspect tells.
	const exists = await docker
		.getService(name)
		.inspect()
		.then(() => true)
		.catch(allowStatus(404));
	if (!exists) return "stopped";
	const tasks = await docker.listTasks({
		filters: JSON.stringify({ service: [name], "desired-state": ["running"] }),
	});
	const running = tasks.some(({ Status }) => Status?.State === "running");
	return running ? "running" : "not-running";
};

// The "vector" host snapshot behind the Logs & Metrics screen.
export const readVectorServices = async (host: Host) => {
	const docker = host.docker();
	return {
		vector: await serviceStatus(docker, VECTOR_SERVICE_NAME),
		cadvisor: await serviceStatus(docker, CADVISOR_SERVICE_NAME),
	};
};
