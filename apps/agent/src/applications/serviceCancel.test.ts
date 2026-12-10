import type Dockerode from "dockerode";
import { describe, expect, test } from "vitest";
import { deployFailure } from "../handlers/applications/common";
import type { JobContext } from "../handlers/types";
import { JobFailure } from "../handlers/types";
import type { Host } from "../host/types";
import { FailedAfterHandoff } from "../lib/handoff";
import { deployService, type ServiceInput } from "./service";

const OURS = "2026-12-02T11:00:00Z";

// A running service; once updated, Swarm rolls the new version back.
const fakeHost = (onUpdate: () => void) => {
	let updated = false;
	const docker = {
		getService: () => ({
			inspect: async () =>
				updated
					? {
							Version: { Index: 12 },
							Spec: { TaskTemplate: { ForceUpdate: 3 } },
							UpdateStatus: {
								State: "rollback_completed",
								StartedAt: OURS,
								Message: "rollback completed",
							},
						}
					: {
							Version: { Index: "10" },
							Spec: { TaskTemplate: { ForceUpdate: 3 } },
						},
			update: async () => {
				updated = true;
				onUpdate();
			},
		}),
		listTasks: async () => [
			{
				DesiredState: "running",
				CreatedAt: "2026-12-02T11:00:01Z",
				Spec: { ForceUpdate: 4 },
				Status: { State: "running" },
			},
		],
		listNodes: async () => [],
	} as unknown as Dockerode;
	return { docker: () => docker } as unknown as Host;
};

const input: ServiceInput = {
	appName: "shop",
	image: "shop:2",
	env: [],
	command: null,
	args: [],
	replicas: 1,
	swarm: {},
	resources: {},
	mounts: [],
	ports: [],
	labels: {
		organizationId: "o",
		projectId: "p",
		environmentId: "e",
		serviceKind: "application",
		serviceId: "s",
		serviceName: "Shop",
	},
	trusted: true,
};

describe("a cancel while Swarm rolls the new version out", () => {
	test("does not hide Swarm's outcome: the rollback is the job's failure", async () => {
		const controller = new AbortController();
		const lines: string[] = [];
		const error = await deployService(
			fakeHost(() => controller.abort()),
			input,
			{
				signal: controller.signal,
				log: (line) => lines.push(line),
			},
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(FailedAfterHandoff);
		expect((error as Error).message).toContain("Swarm rolled the update back");
		expect(lines).toEqual([
			"Cancel arrived after Swarm took the new version: the rollout goes on and its outcome is reported.",
		]);

		const failure = deployFailure(
			{ signal: controller.signal } as JobContext,
			error,
		);
		expect(failure.message).toContain("Swarm rolled the update back");
		expect(failure.error).toBeInstanceOf(JobFailure);
		expect((failure.error as JobFailure).despiteCancel).toBe(true);
	});

	test("a cancel before the hand-off still reads as Cancelled", () => {
		const controller = new AbortController();
		controller.abort();
		const failure = deployFailure(
			{ signal: controller.signal } as JobContext,
			new Error("The operation was aborted"),
		);
		expect(failure.message).toBe("Cancelled");
		expect(failure.error).not.toBeInstanceOf(JobFailure);
	});
});
