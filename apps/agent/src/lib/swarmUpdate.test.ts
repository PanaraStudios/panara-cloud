import type Dockerode from "dockerode";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	createBaseline,
	REQUEST_TIMEOUT_MS,
	type UpdateBaseline,
	updateBaseline,
	updateTimeoutMs,
	waitForServiceUpdate,
} from "./swarmUpdate";

type Status = { State?: string; StartedAt?: string; Message?: string };
type Step = { version: number; forceUpdate?: number; status?: Status };

const OLD = "2026-12-02T10:00:00Z";
const OURS = "2026-12-02T11:00:00Z";

// A service whose inspect walks through `steps`, staying on the last one.
const fakeDocker = (steps: Step[], tasks: object[] = []) => {
	let at = 0;
	let inspects = 0;
	const docker = {
		getService: () => ({
			inspect: async () => {
				inspects++;
				const step = steps[Math.min(at++, steps.length - 1)] as Step;
				return {
					Version: { Index: step.version },
					Spec: { TaskTemplate: { ForceUpdate: step.forceUpdate ?? 4 } },
					UpdateStatus: step.status,
				};
			},
		}),
		listTasks: async () => tasks,
	};
	return { docker: docker as unknown as Dockerode, inspects: () => inspects };
};

// A task of the new version (ForceUpdate 4), started by our update.
const NEW_RUNNING = {
	ID: "n0",
	DesiredState: "running",
	CreatedAt: "2026-12-02T11:00:01Z",
	Spec: { ForceUpdate: 4 },
	Status: { State: "running" },
};

const baseline: UpdateBaseline = {
	wait: "update",
	version: 10,
	startedAt: OLD,
	forceUpdate: 4,
	timeoutMs: 60_000,
	monitorMs: 5_000,
};

const clock = () => {
	let time = 0;
	return {
		now: () => time,
		sleep: async (ms: number, signal?: AbortSignal) => {
			if (signal?.aborted) throw new Error("Cancelled");
			time += ms;
		},
	};
};

describe("waiting for a Swarm service update", () => {
	test("an update that completes succeeds, ignoring the previous update's status", async () => {
		const { docker, inspects } = fakeDocker(
			[
				{
					version: 10,
					forceUpdate: 3,
					status: { State: "completed", StartedAt: OLD },
				},
				{ version: 11, status: { State: "completed", StartedAt: OLD } },
				{ version: 12, status: { State: "updating", StartedAt: OURS } },
				{ version: 13, status: { State: "completed", StartedAt: OURS } },
			],
			[NEW_RUNNING],
		);
		await waitForServiceUpdate(docker, "app", baseline, clock());
		expect(inspects()).toBe(4);
	});

	test("completed over a failed new version (FailureAction continue) is a failure", async () => {
		const failedTask = {
			ID: "n1",
			DesiredState: "shutdown",
			CreatedAt: "2026-12-02T11:00:02Z",
			Spec: { ForceUpdate: 4 },
			Status: {
				State: "failed",
				Err: "task: non-zero exit (1)",
				ContainerStatus: { ExitCode: 1 },
			},
		};
		const oldRunning = { ...NEW_RUNNING, ID: "o1", Spec: { ForceUpdate: 3 } };
		const { docker } = fakeDocker(
			[{ version: 13, status: { State: "completed", StartedAt: OURS } }],
			[failedTask, oldRunning],
		);
		await expect(
			waitForServiceUpdate(docker, "app", baseline, clock()),
		).rejects.toThrow(
			"Swarm completed the update but the new version is not running (0 of 1 tasks running, 1 failed): task: non-zero exit (1), exit code 1",
		);
		const oneFailedOneRunning = fakeDocker(
			[{ version: 13, status: { State: "completed", StartedAt: OURS } }],
			[failedTask, NEW_RUNNING],
		);
		await expect(
			waitForServiceUpdate(
				oneFailedOneRunning.docker,
				"app",
				baseline,
				clock(),
			),
		).rejects.toThrow("1 of 1 tasks running, 1 failed");
	});

	test("a rollback fails the deploy with Swarm's message and the task's error", async () => {
		const { docker } = fakeDocker(
			[
				{ version: 11, status: { State: "updating", StartedAt: OURS } },
				{
					version: 12,
					forceUpdate: 3,
					status: { State: "rollback_started", StartedAt: OURS },
				},
				{
					version: 13,
					forceUpdate: 3,
					status: {
						State: "rollback_completed",
						StartedAt: OURS,
						Message: "rollback completed",
					},
				},
			],
			[
				{
					CreatedAt: "2026-12-02T09:00:00Z",
					Status: { State: "failed", Err: "an older failure" },
				},
				{
					CreatedAt: "2026-12-02T11:00:05Z",
					Status: {
						State: "failed",
						Err: "task: non-zero exit (137): dockerexec: unhealthy container",
						ContainerStatus: { ExitCode: 137 },
					},
				},
				{ CreatedAt: "2026-12-02T11:00:09Z", Status: { State: "running" } },
			],
		);
		await expect(
			waitForServiceUpdate(docker, "app", baseline, clock()),
		).rejects.toThrow(
			"Swarm rolled the update back and the previous version keeps running (rollback completed). The new version failed: task: non-zero exit (137): dockerexec: unhealthy container, exit code 137",
		);
	});

	test.each([
		["paused", "Swarm paused the update"],
		["rollback_paused", "Swarm paused the rollback of the update"],
	])("a %s update fails the deploy", async (State, message) => {
		const { docker } = fakeDocker([
			{ version: 11, status: { State, StartedAt: OURS } },
		]);
		await expect(
			waitForServiceUpdate(docker, "app", baseline, clock()),
		).rejects.toThrow(message);
	});

	test("a rollback seen first still belongs to this update", async () => {
		const { docker } = fakeDocker([
			{
				version: 12,
				forceUpdate: 3,
				status: { State: "rollback_completed", StartedAt: OURS },
			},
		]);
		await expect(
			waitForServiceUpdate(docker, "app", baseline, clock()),
		).rejects.toThrow("Swarm rolled the update back");
	});

	test("another update that takes over is reported", async () => {
		const { docker } = fakeDocker([
			{
				version: 11,
				forceUpdate: 5,
				status: { State: "updating", StartedAt: OURS },
			},
		]);
		await expect(
			waitForServiceUpdate(docker, "app", baseline, clock()),
		).rejects.toThrow("Another update of the service took over");
		const later = fakeDocker([
			{ version: 11, status: { State: "updating", StartedAt: OURS } },
			{
				version: 12,
				status: { State: "updating", StartedAt: "2026-12-02T12:00:00Z" },
			},
		]);
		await expect(
			waitForServiceUpdate(later.docker, "app", baseline, clock()),
		).rejects.toThrow("Another update of the service took over");
	});

	test("gives up after the timeout with the last state", async () => {
		const { docker } = fakeDocker([
			{ version: 11, status: { State: "updating", StartedAt: OURS } },
		]);
		await expect(
			waitForServiceUpdate(docker, "app", baseline, clock()),
		).rejects.toThrow(
			"Swarm did not finish updating app within 60s (last state: updating)",
		);
	});

	test("stops at a cancel", async () => {
		const { docker } = fakeDocker([
			{ version: 11, status: { State: "updating", StartedAt: OURS } },
		]);
		const controller = new AbortController();
		controller.abort();
		await expect(
			waitForServiceUpdate(docker, "app", baseline, {
				...clock(),
				signal: controller.signal,
			}),
		).rejects.toThrow("Cancelled");
		await expect(
			waitForServiceUpdate(docker, "app", baseline, {
				signal: controller.signal,
				pollMs: 10_000,
			}),
		).rejects.toThrow("Cancelled");
	});

	test("nothing is watched when there is nothing to run", async () => {
		const { docker, inspects } = fakeDocker([{ version: 11 }]);
		await waitForServiceUpdate(docker, "app", { ...baseline, wait: "none" });
		expect(inspects()).toBe(0);
	});
});

// A created or scaled-up service: Swarm reports no update, its tasks are
// watched. `rounds` are the task lists of successive looks.
const startingService = (
	rounds: object[][],
	mode: object = { Replicated: { Replicas: 2 } },
) => {
	let at = 0;
	return {
		getService: () => ({
			inspect: async () => ({ Version: { Index: 12 }, Spec: { Mode: mode } }),
		}),
		listTasks: async () => rounds[Math.min(at++, rounds.length - 1)],
	} as unknown as Dockerode;
};

const task = (state: string, extra: object = {}, id = "t1") => ({
	ID: id,
	DesiredState: state === "failed" ? "shutdown" : "running",
	CreatedAt: "2026-12-02T11:00:01Z",
	Spec: { ForceUpdate: 4 },
	Status: { State: state },
	...extra,
});

describe("waiting for new tasks (created, or scaled up from 0)", () => {
	const start: UpdateBaseline = { ...baseline, wait: "start" };

	test("every one of them running through the monitor period is success", async () => {
		const looks = { n: 0 };
		const docker = startingService([
			[task("starting", {}, "a"), task("starting", {}, "b")],
			[task("running", {}, "a"), task("starting", {}, "b")],
			[task("running", {}, "a"), task("running", {}, "b")],
		]);
		const time = clock();
		await waitForServiceUpdate(docker, "app", start, {
			...time,
			sleep: async (ms) => {
				looks.n++;
				await time.sleep(ms);
			},
		});
		// Two looks until b runs too, then five seconds of b running.
		expect(looks.n).toBe(2 + 5);
	});

	test("tasks replaced at every look never count as running steadily", async () => {
		let n = 0;
		const docker = {
			getService: () => ({
				inspect: async () => ({
					Version: { Index: 12 },
					Spec: { Mode: { Replicated: { Replicas: 1 } } },
				}),
			}),
			listTasks: async () => [task("running", {}, `task-${n++}`)],
		} as unknown as Dockerode;
		await expect(
			waitForServiceUpdate(docker, "app", start, clock()),
		).rejects.toThrow(
			"Swarm did not start app within 60s (1/1 tasks running, 0 for 5s)",
		);
	});

	test("a task that fails first is the deploy's failure", async () => {
		const docker = startingService([
			[task("starting"), task("starting")],
			[
				task("running"),
				task("failed", {
					Status: {
						State: "failed",
						Err: "task: non-zero exit (137): dockerexec: unhealthy container",
						ContainerStatus: { ExitCode: 137 },
					},
				}),
				task("starting"),
			],
		]);
		await expect(
			waitForServiceUpdate(docker, "app", start, clock()),
		).rejects.toThrow(
			"The new version failed to start: task: non-zero exit (137): dockerexec: unhealthy container, exit code 137",
		);
	});

	test("tasks of the version before are not this deploy's", async () => {
		const docker = startingService([
			[
				task("failed", { Spec: { ForceUpdate: 3 } }, "old"),
				task("running", {}, "a"),
				task("running", {}, "b"),
			],
		]);
		await waitForServiceUpdate(docker, "app", start, clock());
	});

	test("a global service needs its task on every node", async () => {
		const docker = startingService(
			[
				[
					task("running", {}, "a"),
					task("starting", {}, "b"),
					task("running", {}, "c"),
				],
			],
			{ Global: {} },
		);
		await expect(
			waitForServiceUpdate(docker, "app", start, clock()),
		).rejects.toThrow(
			"Swarm did not start app within 60s (2/3 tasks running, 2 for 5s)",
		);
	});
});

describe("the update baseline", () => {
	const inspect = {
		Version: { Index: "10" as unknown as number },
		UpdateStatus: { State: "completed", StartedAt: OLD },
	};
	const running = [{ Status: { State: "running" } }];
	const withNodes = (tasks: object[], nodes: object[] = []) =>
		({
			listTasks: async () => tasks,
			listNodes: async () => nodes,
		}) as unknown as Dockerode;

	test("records the version and the previous operation", async () => {
		await expect(
			updateBaseline(withNodes(running), "app", inspect, {
				forceUpdate: 4,
				spec: { Mode: { Replicated: { Replicas: 2 } } },
			}),
		).resolves.toEqual({
			wait: "update",
			version: 10,
			startedAt: OLD,
			forceUpdate: 4,
			timeoutMs: 600_000,
			monitorMs: 5_000,
		});
	});

	test.each([
		[
			"tasks, even none of them running (crash looping)",
			{},
			[{ Status: { State: "starting" } }],
			"update",
		],
		["no task (scaled up from 0)", {}, [], "start"],
		[
			"scaled to zero",
			{ Mode: { Replicated: { Replicas: 0 } } },
			running,
			"none",
		],
		["a job", { Mode: { ReplicatedJob: {} } }, running, "none"],
		[
			"a global service with tasks",
			{ Mode: { Global: {} } },
			running,
			"update",
		],
	])("a service with %s", async (_label, spec, tasks, wait) => {
		const result = await updateBaseline(withNodes(tasks), "app", inspect, {
			forceUpdate: 4,
			spec,
		});
		expect(result.wait).toBe(wait);
	});

	test("a new service waits for its tasks unless it runs none", async () => {
		const docker = withNodes([]);
		expect((await createBaseline(docker, {})).wait).toBe("start");
		expect(
			(await createBaseline(docker, { Mode: { Replicated: { Replicas: 0 } } }))
				.wait,
		).toBe("none");
		expect(
			(await createBaseline(docker, { Mode: { GlobalJob: {} } })).wait,
		).toBe("none");
	});

	// Per task: stop grace 10s (default); no health check.
	const extra = 5 * 60_000 + 60_000;

	test("the budget follows Swarm's updater, with room for pulls, never under ten minutes", () => {
		expect(updateTimeoutMs({})).toBe(600_000);
		const twenty = {
			Mode: { Replicated: { Replicas: 20 } },
			UpdateConfig: {
				Parallelism: 1,
				Monitor: 30_000_000_000,
				Delay: 10_000_000_000,
			},
			RollbackConfig: { Parallelism: 0 },
		};
		expect(updateTimeoutMs(twenty, twenty)).toBe(
			20 * (10_000 + 10_000 + 30_000) +
				30_000 +
				(10_000 + 5_000) +
				5_000 +
				extra,
		);
	});

	test("one replica with a ten-minute delay: Swarm takes over twenty minutes to succeed", () => {
		const spec = { UpdateConfig: { Parallelism: 1, Delay: 600_000_000_000 } };
		const budget = updateTimeoutMs(spec, spec);
		// Delay after the only batch, then monitoring for Delay + 1s.
		const swarmTakes = 600_000 + 601_000;
		expect(budget).toBeGreaterThan(swarmTakes);
		expect(budget).toBe(
			10_000 + 600_000 + 5_000 + 601_000 + (10_000 + 5_000) + 5_000 + extra,
		);
	});

	test("a health check's start period and checks are part of each task's start", () => {
		const health = {
			Test: ["CMD-SHELL", "curl -f localhost"],
			Interval: 10_000_000_000,
			Timeout: 5_000_000_000,
			StartPeriod: 120_000_000_000,
			Retries: 3,
		};
		const spec = (HealthCheck: object) => ({
			Mode: { Replicated: { Replicas: 5 } },
			TaskTemplate: {
				ContainerSpec: { HealthCheck, StopGracePeriod: 30_000_000_000 },
			},
		});
		const perTask = 30_000 + 120_000 + (10_000 + 5_000) * 4;
		expect(updateTimeoutMs(spec(health), spec(health))).toBe(
			2 * (5 * (perTask + 5_000) + 5_000) + extra,
		);
		expect(
			updateTimeoutMs(spec({ Test: ["NONE"] }), spec({ Test: ["NONE"] })),
		).toBe(2 * (5 * (30_000 + 5_000) + 5_000) + extra);
	});

	test("the rollback is budgeted from the previous spec, which it goes back to", () => {
		const fast = {
			Mode: { Replicated: { Replicas: 3 } },
			UpdateConfig: { Parallelism: 3 },
			RollbackConfig: { Parallelism: 3 },
		};
		const slowPrevious = {
			Mode: { Replicated: { Replicas: 3 } },
			RollbackConfig: {
				Parallelism: 1,
				Delay: 300_000_000_000,
				Monitor: 60_000_000_000,
			},
			TaskTemplate: { ContainerSpec: { StopGracePeriod: 120_000_000_000 } },
		};
		const forward = 1 * (10_000 + 5_000) + 5_000;
		const rollback = 3 * (120_000 + 300_000 + 60_000) + 301_000;
		expect(updateTimeoutMs(fast, slowPrevious)).toBe(
			forward + rollback + extra,
		);
		expect(updateTimeoutMs(fast, fast)).toBe(600_000);
	});

	test("a global service's timeout counts its ready, active nodes", async () => {
		const node = (State: string, Availability: string) => ({
			Status: { State },
			Spec: { Availability },
		});
		const nodes = [
			...Array.from({ length: 40 }, () => node("ready", "active")),
			node("down", "active"),
			node("ready", "drain"),
		];
		const spec = {
			Mode: { Global: {} },
			UpdateConfig: { Parallelism: 1, Monitor: 30_000_000_000 },
		};
		const result = await updateBaseline(
			withNodes(running, nodes),
			"app",
			inspect,
			{
				forceUpdate: 4,
				spec,
			},
		);
		// The inspect carries no previous spec here: no rollback phase.
		expect(result.timeoutMs).toBe(40 * (10_000 + 30_000) + 30_000 + extra);
		expect(updateTimeoutMs(spec)).toBe(600_000);
	});
});

describe("a Docker that stops answering", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	test("ends the wait by its budget, saying Docker did not answer", async () => {
		vi.useFakeTimers();
		const docker = {
			getService: () => ({ inspect: () => new Promise(() => {}) }),
			listTasks: () => new Promise(() => {}),
		} as unknown as Dockerode;
		for (const wait of ["update", "start"] as const) {
			const outcome = waitForServiceUpdate(docker, "app", {
				...baseline,
				wait,
			}).catch((error: unknown) => String(error));
			await vi.advanceTimersByTimeAsync(60_000 + REQUEST_TIMEOUT_MS * 3);
			await expect(outcome).resolves.toMatch(
				/within 60s .*last Docker error: Docker did not answer the service inspect within 30s/,
			);
		}
	});

	test("a request that times out once is asked again", async () => {
		vi.useFakeTimers();
		let inspects = 0;
		const docker = {
			getService: () => ({
				inspect: () =>
					++inspects === 1
						? new Promise(() => {})
						: Promise.resolve({
								Version: { Index: 11 },
								Spec: { TaskTemplate: { ForceUpdate: 4 } },
								UpdateStatus: { State: "completed", StartedAt: OURS },
							}),
			}),
			listTasks: async () => [NEW_RUNNING],
		} as unknown as Dockerode;
		const outcome = waitForServiceUpdate(docker, "app", baseline);
		await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 2_000);
		await expect(outcome).resolves.toBeUndefined();
		expect(inspects).toBe(2);
	});
});
