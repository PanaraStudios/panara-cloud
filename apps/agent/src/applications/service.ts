import type Dockerode from "dockerode";
import type { CreateServiceOptions } from "dockerode";
import type { Host } from "../host/types";
import { assertBindMountsAllowed } from "../lib/bindPolicy";
import { HIDDEN_FROM_TRAEFIK } from "../lib/constants";
import { allowStatus } from "../lib/dockerStatus";
import { afterHandoff } from "../lib/handoff";
import { assertSwarmSpecAllowed } from "../lib/servicePolicy";
import {
	appendShmMount,
	calculateResources,
	generateMounts,
	generateServiceConfig,
	inSequence,
	type Mount,
	type PanaraCloudLabels,
	panaraCloudLabels,
	type Resources,
	type SwarmSettings,
} from "../lib/swarm";
import {
	createBaseline,
	type UpdateBaseline,
	updateBaseline,
	waitForServiceUpdate,
} from "../lib/swarmUpdate";

export type ServicePort = {
	publishedPort: number;
	targetPort: number;
	protocol: "tcp" | "udp";
	publishMode: "ingress" | "host";
};

export type ServiceInput = {
	appName: string;
	image: string;
	// Resolved KEY=value pairs.
	env: string[];
	command: string | null;
	args: string[];
	replicas: number;
	swarm: SwarmSettings;
	resources: Resources;
	mounts: Mount[];
	ports: ServicePort[];
	labels: PanaraCloudLabels;
	auth?: { username: string; password: string; serveraddress: string };
	// The job's `trusted` flag; see lib/bindPolicy.ts.
	trusted: boolean;
};

const endpointPort = ({
	publishMode,
	protocol,
	targetPort,
	publishedPort,
}: ServicePort) => ({
	PublishMode: publishMode,
	Protocol: protocol,
	TargetPort: targetPort,
	PublishedPort: publishedPort,
});

// Swarm service spec for an application.
export const buildServiceSpec = (input: ServiceInput): CreateServiceOptions => {
	const config = generateServiceConfig({
		...input.swarm,
		replicas: input.replicas,
		hasMounts: input.mounts.length > 0,
	});
	const labels = panaraCloudLabels(input.labels);
	const container: Record<string, unknown> = {
		HealthCheck: config.HealthCheck,
		Image: input.image,
		Env: input.env,
		Mounts: appendShmMount(
			generateMounts(input.appName, input.mounts),
			input.resources.shmSize,
		),
	};
	if (config.StopGracePeriod !== undefined) {
		container.StopGracePeriod = config.StopGracePeriod;
	}
	const words = input.command?.trim().split(" ").filter(Boolean) ?? [];
	if (words.length > 0) container.Command = words;
	if (input.args.length > 0) container.Args = input.args;
	if (config.Ulimits) container.Ulimits = config.Ulimits;
	// Routed through Traefik's files. The Swarm labels an instance
	// administrator sets come after and may say otherwise.
	container.Labels = { ...HIDDEN_FROM_TRAEFIK, ...config.Labels, ...labels };
	return {
		...(input.auth && { authconfig: input.auth }),
		Name: input.appName,
		Labels: labels,
		TaskTemplate: {
			ContainerSpec: container,
			Networks: config.Networks,
			...(config.LogDriver && { LogDriver: config.LogDriver }),
			RestartPolicy: config.RestartPolicy,
			Placement: config.Placement,
			Resources: calculateResources(input.resources),
		},
		Mode: config.Mode,
		RollbackConfig: config.RollbackConfig,
		UpdateConfig: config.UpdateConfig,
		EndpointSpec: config.EndpointSpec ?? {
			Ports: input.ports.map(endpointPort),
		},
	} as CreateServiceOptions;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type CreateAuth = Parameters<Dockerode["createService"]>[0];

// Creates the service or rolls it to the new spec. Registry credentials are
// passed explicitly so Swarm can pull private images on every node; labels
// added to the service outside Panara Cloud are kept.
export const upsertApplicationService = async (
	host: Host,
	spec: CreateServiceOptions,
): Promise<{
	action: "created" | "updated";
	forceUpdate: number;
	baseline: UpdateBaseline;
}> => {
	const docker = host.docker();
	const { authconfig, ...settings } = spec as CreateServiceOptions & {
		authconfig?: object;
	};
	const name = settings.Name as string;
	const service = () => docker.getService(name);
	const found = await service().inspect().catch(allowStatus(404));
	if (!found) {
		const baseline = await createBaseline(docker, settings);
		await docker.createService((authconfig ?? {}) as CreateAuth, settings);
		return { action: "created", forceUpdate: 0, baseline };
	}
	const baseline = await inSequence(async () => {
		const current = await service().inspect();
		const forceUpdate = (current.Spec?.TaskTemplate?.ForceUpdate ?? 0) + 1;
		const baseline = await updateBaseline(docker, name, current, {
			forceUpdate,
			spec: settings,
		});
		await service().update({
			...settings,
			...(authconfig && { authconfig }),
			version: Number.parseInt(current.Version.Index, 10),
			Labels: { ...current.Spec?.Labels, ...settings.Labels },
			TaskTemplate: { ...settings.TaskTemplate, ForceUpdate: forceUpdate },
		});
		return baseline;
	});
	return { action: "updated", forceUpdate: baseline.forceUpdate, baseline };
};

type Task = {
	DesiredState?: string;
	Spec?: { ForceUpdate?: number };
	Status?: { State?: string; Err?: string };
};

const BEFORE_START = new Set(["new", "allocated", "pending"]);

// One look at the tasks of the new version: throws what Swarm reported on a
// task it could not place or start, true once every task meant to run is
// past scheduling.
const scheduled = (tasks: Task[]): boolean => {
	const rejected = tasks.find((task) => task.Status?.State === "rejected");
	if (rejected) {
		throw new Error(
			`Swarm rejected the new version: ${rejected.Status?.Err ?? "unknown error"}`,
		);
	}
	const current = tasks.filter((task) => task.DesiredState === "running");
	const stuck = current.find(
		(task) => task.Status?.State === "pending" && task.Status.Err,
	);
	if (stuck) {
		throw new Error(
			`Swarm could not start the new version: ${stuck.Status?.Err}. Lower the memory/CPU reservation or free resources on the server.`,
		);
	}
	return (
		current.length > 0 &&
		current.every((task) => !BEFORE_START.has(task.Status?.State ?? ""))
	);
};

// Swarm only reports a task it can't place (e.g. not enough memory) or start
// (e.g. a bind mount whose host path is missing) on the task itself, so watch
// the new tasks briefly and surface that error. Rejected tasks already have
// desired state "shutdown" while Swarm keeps retrying with new ones.
export const waitForScheduling = async (
	host: Host,
	appName: string,
	forceUpdate: number,
	timeoutMs = 5_000,
) => {
	const docker = host.docker();
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const tasks: Task[] = await docker.listTasks({
			filters: JSON.stringify({ service: [appName] }),
		});
		const fresh = tasks.filter(
			(task) => (task.Spec?.ForceUpdate ?? 0) === forceUpdate,
		);
		if (scheduled(fresh)) return;
		await sleep(300);
	}
};

// Once Swarm has the new spec a cancel can't take it back, so the wait for
// its outcome runs on (see lib/handoff.ts) and the job ends as Swarm's
// rollout did.
export const deployService = async (
	host: Host,
	input: ServiceInput,
	options: { signal?: AbortSignal; log?: (line: string) => void } = {},
) => {
	await assertBindMountsAllowed(
		host,
		input.appName,
		input.mounts,
		input.trusted,
	);
	const spec = buildServiceSpec(input);
	assertSwarmSpecAllowed(spec, input.trusted);
	const result = await upsertApplicationService(host, spec);
	await afterHandoff(
		async () => {
			await waitForScheduling(host, input.appName, result.forceUpdate);
			await waitForServiceUpdate(host.docker(), input.appName, result.baseline);
		},
		{
			signal: options.signal,
			onLateCancel: () =>
				options.log?.(
					"Cancel arrived after Swarm took the new version: the rollout goes on and its outcome is reported.",
				),
		},
	);
	return result;
};
