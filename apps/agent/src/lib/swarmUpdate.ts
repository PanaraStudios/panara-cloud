import type Dockerode from "dockerode";
import { withDeadline } from "./deadline";

// What a service looked like right before we changed it, and so what to
// wait for: "update" when it had tasks (Swarm's updater replaces them and
// reports in UpdateStatus, a crash-looping service included), "start" when
// it had none (created, or scaled up from 0: Swarm starts the tasks without
// an update and never reports one), "none" when there is nothing to run
// (scaled to 0, a job).
export type UpdateBaseline = {
	wait: "update" | "start" | "none";
	version: number;
	// UpdateStatus.StartedAt of the operation before ours, if any.
	startedAt?: string;
	forceUpdate: number;
	timeoutMs: number;
	// How long new tasks must keep running to count (Swarm's update monitor).
	monitorMs: number;
};

type UpdateConfig = {
	Parallelism?: number;
	Delay?: number;
	Monitor?: number;
	MaxFailureRatio?: number;
};

type HealthCheck = {
	Test?: string[];
	Interval?: number;
	Timeout?: number;
	StartPeriod?: number;
	Retries?: number;
};

type ServiceInfo = {
	Version?: { Index?: number | string };
	Spec?: {
		Mode?: {
			Replicated?: { Replicas?: number };
			Global?: unknown;
			ReplicatedJob?: unknown;
			GlobalJob?: unknown;
		};
		TaskTemplate?: {
			ForceUpdate?: number;
			ContainerSpec?: {
				HealthCheck?: HealthCheck;
				StopGracePeriod?: number;
			};
		};
		UpdateConfig?: UpdateConfig;
		RollbackConfig?: UpdateConfig;
	};
	UpdateStatus?: { State?: string; StartedAt?: string; Message?: string };
};

type Task = {
	ID?: string;
	CreatedAt?: string;
	DesiredState?: string;
	Spec?: { ForceUpdate?: number };
	Status?: {
		State?: string;
		Err?: string;
		Message?: string;
		ContainerStatus?: { ExitCode?: number };
	};
};

const MIN_TIMEOUT_MS = 10 * 60_000;
const TIMEOUT_MARGIN_MS = 60_000;
// New tasks may first pull their image.
const PULL_MARGIN_MS = 5 * 60_000;
const NS_PER_MS = 1_000_000;
// Docker's defaults when the spec leaves them out.
const DEFAULT_MONITOR_MS = 5_000;
const DEFAULT_STOP_GRACE_MS = 10_000;
const DEFAULT_HEALTH = { interval: 30_000, timeout: 30_000, retries: 3 };

const ms = (ns: number | undefined) => (ns ?? 0) / NS_PER_MS;

// How long one new task may take to count as running: Swarm reports a task
// with a health check as running once it is healthy, which can take the start
// period and then every allowed check.
const taskStartMs = (spec: ServiceInfo["Spec"]) => {
	const health = spec?.TaskTemplate?.ContainerSpec?.HealthCheck;
	const stopGrace =
		spec?.TaskTemplate?.ContainerSpec?.StopGracePeriod !== undefined
			? ms(spec.TaskTemplate.ContainerSpec.StopGracePeriod)
			: DEFAULT_STOP_GRACE_MS;
	if (!health?.Test?.length || health.Test[0] === "NONE") return stopGrace;
	const interval = ms(health.Interval) || DEFAULT_HEALTH.interval;
	const timeout = ms(health.Timeout) || DEFAULT_HEALTH.timeout;
	const retries = health.Retries || DEFAULT_HEALTH.retries;
	return (
		stopGrace + ms(health.StartPeriod) + (interval + timeout) * (retries + 1)
	);
};

// Swarm's updater (swarmkit update/updater.go) starts each batch's tasks,
// waits until they run, sleeps Delay after every batch (the last one too),
// then watches for failures for Monitor, or Delay + 1s when Delay is longer.
const phaseMs = (
	config: UpdateConfig | undefined,
	replicas: number,
	perTask: number,
) => {
	const parallelism = config?.Parallelism ?? 1;
	const batches =
		parallelism <= 0 ? 1 : Math.ceil(Math.max(1, replicas) / parallelism);
	const monitor = ms(config?.Monitor) || DEFAULT_MONITOR_MS;
	const delay = ms(config?.Delay);
	const finalMonitor = delay >= monitor ? delay + 1_000 : monitor;
	return batches * (perTask + delay + monitor) + finalMonitor;
};

const replicasOf = (spec: ServiceInfo["Spec"], globalNodes: number) =>
	spec?.Mode?.Global ? globalNodes : (spec?.Mode?.Replicated?.Replicas ?? 1);

// Long enough for an update and its rollback to go through every batch, with
// room for image pulls, never less than ten minutes. The update runs the new
// spec with its UpdateConfig; a rollback goes back to the previous spec, its
// tasks and its RollbackConfig (swarmkit's updater). Without a previous spec
// (a create) there is no rollback. A global service has a task on each
// eligible node.
export const updateTimeoutMs = (
	spec: ServiceInfo["Spec"],
	previous?: ServiceInfo["Spec"],
	globalNodes = 1,
) =>
	Math.max(
		MIN_TIMEOUT_MS,
		phaseMs(
			spec?.UpdateConfig,
			replicasOf(spec, globalNodes),
			taskStartMs(spec),
		) +
			(previous
				? phaseMs(
						previous.RollbackConfig,
						replicasOf(previous, globalNodes),
						taskStartMs(previous),
					)
				: 0) +
			PULL_MARGIN_MS +
			TIMEOUT_MARGIN_MS,
	);

// Each Docker request gets this long: a stalled daemon must not hold a
// deploy for ever (a cancel no longer stops the wait once Swarm has the spec).
export const REQUEST_TIMEOUT_MS = 30_000;

class DockerTimeout extends Error {}

const request = <T>(work: Promise<T>, what: string) =>
	withDeadline(
		work,
		REQUEST_TIMEOUT_MS,
		() =>
			new DockerTimeout(
				`Docker did not answer ${what} within ${REQUEST_TIMEOUT_MS / 1000}s`,
			),
	);

const monitorMs = (spec: ServiceInfo["Spec"]) =>
	ms(spec?.UpdateConfig?.Monitor) || DEFAULT_MONITOR_MS;

// Every ready, active node: placement constraints are not evaluated, so this
// can only make the budget longer than needed.
const eligibleNodes = async (docker: Dockerode) => {
	try {
		const nodes: {
			Status?: { State?: string };
			Spec?: { Availability?: string };
		}[] = await request(docker.listNodes(), "the node list");
		return Math.max(
			1,
			nodes.filter(
				(node) =>
					node.Status?.State === "ready" &&
					node.Spec?.Availability === "active",
			).length,
		);
	} catch {
		return 1;
	}
};

const timeoutFor = async (
	docker: Dockerode,
	spec: ServiceInfo["Spec"],
	previous?: ServiceInfo["Spec"],
) =>
	updateTimeoutMs(
		spec,
		previous,
		spec?.Mode?.Global || previous?.Mode?.Global
			? await eligibleNodes(docker)
			: 1,
	);

const wantsTasks = (spec: ServiceInfo["Spec"]) => {
	const mode = spec?.Mode;
	if (mode?.ReplicatedJob || mode?.GlobalJob) return false;
	return mode?.Replicated?.Replicas !== 0;
};

// An unreadable task list counts as having tasks: Swarm's update status is
// then what the wait reads, with the timeout as the last word.
const hasTasks = async (docker: Dockerode, name: string) => {
	try {
		const tasks: Task[] = await request(
			docker.listTasks({
				filters: JSON.stringify({
					service: [name],
					"desired-state": ["running"],
				}),
			}),
			"the task list",
		);
		return tasks.length > 0;
	} catch {
		return true;
	}
};

// A service Swarm is about to create.
export const createBaseline = async (
	docker: Dockerode,
	spec: ServiceInfo["Spec"],
): Promise<UpdateBaseline> => ({
	wait: wantsTasks(spec) ? "start" : "none",
	version: 0,
	forceUpdate: spec?.TaskTemplate?.ForceUpdate ?? 0,
	timeoutMs: await timeoutFor(docker, spec),
	monitorMs: monitorMs(spec),
});

// Read right before the update, from the inspect whose version it uses.
export const updateBaseline = async (
	docker: Dockerode,
	name: string,
	inspect: ServiceInfo,
	next: { forceUpdate: number; spec: ServiceInfo["Spec"] },
): Promise<UpdateBaseline> => ({
	wait: !wantsTasks(next.spec)
		? "none"
		: (await hasTasks(docker, name))
			? "update"
			: "start",
	version: Number(inspect.Version?.Index ?? 0),
	startedAt: inspect.UpdateStatus?.StartedAt,
	forceUpdate: next.forceUpdate,
	timeoutMs: await timeoutFor(docker, next.spec, inspect.Spec),
	monitorMs: monitorMs(next.spec),
});

const FAILED_STATES: Record<string, string> = {
	paused: "Swarm paused the update",
	rollback_paused: "Swarm paused the rollback of the update",
	rollback_completed:
		"Swarm rolled the update back and the previous version keeps running",
};

const SUPERSEDED =
	"Another update of the service took over before this one finished";

const FAILED_TASK_STATES = new Set(["failed", "rejected", "orphaned"]);

// e.g. "task: non-zero exit (137): dockerexec: unhealthy container, exit
// code 137".
const describeFailure = (task: Task) => {
	const exitCode = task.Status?.ContainerStatus?.ExitCode;
	return [
		task.Status?.Err || task.Status?.Message,
		exitCode ? `exit code ${exitCode}` : undefined,
	]
		.filter(Boolean)
		.join(", ");
};

const newestFailed = (tasks: Task[], since: number) =>
	tasks
		.filter(
			(task) =>
				FAILED_TASK_STATES.has(task.Status?.State ?? "") &&
				Date.parse(task.CreatedAt ?? "") >= since,
		)
		.sort(
			(a, b) => Date.parse(b.CreatedAt ?? "") - Date.parse(a.CreatedAt ?? ""),
		)[0];

const listTasks = (docker: Dockerode, name: string): Promise<Task[]> =>
	request(
		docker.listTasks({ filters: JSON.stringify({ service: [name] }) }),
		"the task list",
	);

const inspectService = (
	docker: Dockerode,
	name: string,
): Promise<ServiceInfo> =>
	request(docker.getService(name).inspect(), "the service inspect");

// The newest task of this update that failed.
const taskFailure = async (
	docker: Dockerode,
	name: string,
	startedAt: string | undefined,
) => {
	try {
		const failed = newestFailed(
			await listTasks(docker, name),
			startedAt ? Date.parse(startedAt) : 0,
		);
		return failed ? describeFailure(failed) : undefined;
	} catch {
		return undefined;
	}
};

const pause = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		if (signal?.aborted) return reject(new Error("Cancelled"));
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new Error("Cancelled"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});

type WaitOptions = {
	signal?: AbortSignal;
	pollMs?: number;
	now?: () => number;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

// Set once the hard deadline ended the wait, so its loop stops too.
type Watch = { over: boolean; lastError?: string };

// A request that timed out is asked again at the next look; what it said is
// kept for the timeout message.
const look = async <T>(watch: Watch, work: () => Promise<T>) => {
	try {
		return await work();
	} catch (error) {
		if (!(error instanceof DockerTimeout)) throw error;
		watch.lastError = error.message;
		return null;
	}
};

// "completed" means Swarm went through every batch, not that the new version
// runs: with FailureAction "continue" (or a MaxFailureRatio that tolerates
// failures) it completes over failing tasks. Swarm has monitored the update
// already, so this looks once, by the same rule as a start: tasks of the new
// version must be running, and no more of them may have failed than the
// update allowed.
const newVersionFailure = async (
	docker: Dockerode,
	name: string,
	info: ServiceInfo,
	baseline: UpdateBaseline,
	startedAt: string,
): Promise<string | false> => {
	const tasks = (await listTasks(docker, name)).filter(
		(task) =>
			(task.Spec?.ForceUpdate ?? 0) === baseline.forceUpdate &&
			Date.parse(task.CreatedAt ?? "") >= Date.parse(startedAt),
	);
	const running = tasks.filter(
		(task) =>
			task.DesiredState === "running" && task.Status?.State === "running",
	).length;
	const desired = info.Spec?.Mode?.Global
		? 1
		: (info.Spec?.Mode?.Replicated?.Replicas ?? 1);
	const failed = tasks.filter((task) =>
		FAILED_TASK_STATES.has(task.Status?.State ?? ""),
	);
	const allowed = Math.floor(
		(info.Spec?.UpdateConfig?.MaxFailureRatio ?? 0) * Math.max(1, desired),
	);
	if (running > 0 && failed.length <= allowed) return false;
	const newest = newestFailed(failed, 0);
	return `Swarm completed the update but the new version is not running (${running} of ${desired} tasks running${failed.length ? `, ${failed.length} failed` : ""})${newest ? `: ${describeFailure(newest)}` : ""}`;
};

// Swarm accepts a new spec at once and rolls it out afterwards: a task that
// fails its health check or exits makes it pause or roll back the update
// (UpdateConfig.FailureAction), and the old version keeps running.
const waitForUpdateStatus = async (
	docker: Dockerode,
	name: string,
	baseline: UpdateBaseline,
	options: WaitOptions,
	watch: Watch,
) => {
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? pause;
	const deadline = now() + baseline.timeoutMs;
	let ours: string | undefined;
	let last = "pending";
	while (!watch.over) {
		const info = await look(watch, () => inspectService(docker, name));
		const status = info?.UpdateStatus;
		if (
			info &&
			Number(info.Version?.Index ?? 0) > baseline.version &&
			status?.StartedAt &&
			status.StartedAt !== baseline.startedAt
		) {
			if (!ours) {
				const rollingBack = status.State?.startsWith("rollback_");
				if (
					!rollingBack &&
					info.Spec?.TaskTemplate?.ForceUpdate !== baseline.forceUpdate
				) {
					throw new Error(SUPERSEDED);
				}
				ours = status.StartedAt;
			} else if (status.StartedAt !== ours) {
				throw new Error(SUPERSEDED);
			}
			last = status.State ?? last;
			if (status.State === "completed") {
				const failure = await look(watch, () =>
					newVersionFailure(docker, name, info, baseline, ours ?? ""),
				);
				// A timed-out look is asked again; the status stays completed.
				if (failure === null) {
					await sleep(options.pollMs ?? 1_000, options.signal);
					continue;
				}
				if (failure) throw new Error(failure);
				return;
			}
			const failure = status.State ? FAILED_STATES[status.State] : undefined;
			if (failure) {
				const task = await taskFailure(docker, name, ours);
				throw new Error(
					`${failure}${status.Message ? ` (${status.Message})` : ""}${task ? `. The new version failed: ${task}` : ""}`,
				);
			}
		}
		if (now() >= deadline) throw updateTimeout(name, baseline, last, watch);
		await sleep(options.pollMs ?? 1_000, options.signal);
	}
};

// Without an update Swarm only restarts a failing task, for ever, so the new
// tasks are watched the way its update monitor would: every one of them
// running for the whole monitor period is success, the first that fails is
// the deploy's failure. A task replaced meanwhile starts its count again.
const waitForNewTasks = async (
	docker: Dockerode,
	name: string,
	baseline: UpdateBaseline,
	options: WaitOptions,
	watch: Watch,
) => {
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? pause;
	const deadline = now() + baseline.timeoutMs;
	// When each task was first seen running.
	let runningSince = new Map<string, number>();
	let last = "no task yet";
	while (!watch.over) {
		const seen = await look(watch, async () => ({
			info: await inspectService(docker, name),
			tasks: (await listTasks(docker, name)).filter(
				(task) => (task.Spec?.ForceUpdate ?? 0) === baseline.forceUpdate,
			),
		}));
		if (seen) {
			const failed = newestFailed(seen.tasks, 0);
			if (failed) {
				throw new Error(
					`The new version failed to start: ${describeFailure(failed)}`,
				);
			}
			const current = seen.tasks.filter(
				(task) => task.DesiredState === "running",
			);
			const desired = seen.info.Spec?.Mode?.Global
				? Math.max(1, current.length)
				: (seen.info.Spec?.Mode?.Replicated?.Replicas ?? 1);
			const running = current.filter(
				(task) => task.Status?.State === "running",
			);
			const at = now();
			runningSince = new Map(
				running.map((task) => {
					const id = task.ID ?? "";
					return [id, runningSince.get(id) ?? at];
				}),
			);
			const steady = [...runningSince.values()].filter(
				(since) => at - since >= baseline.monitorMs,
			).length;
			last = `${running.length}/${desired} tasks running, ${steady} for ${baseline.monitorMs / 1000}s`;
			if (running.length >= desired && steady >= desired) return;
		}
		if (now() >= deadline) {
			throw new Error(
				`Swarm did not start ${name} within ${Math.round(baseline.timeoutMs / 1000)}s (${last})${watch.lastError ? `; last Docker error: ${watch.lastError}` : ""}`,
			);
		}
		await sleep(options.pollMs ?? 1_000, options.signal);
	}
};

const updateTimeout = (
	name: string,
	baseline: UpdateBaseline,
	last: string,
	watch: Watch,
) =>
	new Error(
		`Swarm did not finish updating ${name} within ${Math.round(baseline.timeoutMs / 1000)}s (last state: ${last})${watch.lastError ? `; last Docker error: ${watch.lastError}` : ""}`,
	);

// Waits for Swarm to carry out a create or update and throws unless the new
// version ends up running. However Docker behaves, it ends by the budget
// (plus one request's time): each request has its own timeout, and the
// whole watch a hard deadline.
export const waitForServiceUpdate = async (
	docker: Dockerode,
	name: string,
	baseline: UpdateBaseline,
	options: WaitOptions = {},
) => {
	if (baseline.wait === "none") return;
	const watch: Watch = { over: false };
	const work =
		baseline.wait === "update"
			? waitForUpdateStatus(docker, name, baseline, options, watch)
			: waitForNewTasks(docker, name, baseline, options, watch);
	try {
		await withDeadline(
			work,
			baseline.timeoutMs + REQUEST_TIMEOUT_MS,
			() =>
				new Error(
					`Docker stopped answering while Swarm updated ${name}; gave up after ${Math.round((baseline.timeoutMs + REQUEST_TIMEOUT_MS) / 1000)}s${watch.lastError ? ` (${watch.lastError})` : ""}`,
				),
		);
	} finally {
		watch.over = true;
	}
};
