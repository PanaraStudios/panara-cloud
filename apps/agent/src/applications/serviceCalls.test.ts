import { describe, expect, test } from "vitest";
import type { Host } from "../host/types";
import { dockerError, goldenFile, recordingDocker } from "../testing/golden";
import {
	buildServiceSpec,
	type ServiceInput,
	upsertApplicationService,
	waitForScheduling,
} from "./service";

const golden = goldenFile(`${__dirname}/serviceCalls.golden.json`);

const base: ServiceInput = {
	appName: "web-abc123",
	image: "web-abc123:latest",
	env: ["A=1"],
	command: null,
	args: [],
	replicas: 1,
	trusted: false,
	swarm: {},
	resources: {},
	mounts: [],
	ports: [],
	labels: {
		organizationId: "org",
		projectId: "p",
		environmentId: "e",
		serviceKind: "application",
		serviceId: "a1",
		serviceName: "Web",
	},
};

const CASES: Record<string, Partial<ServiceInput>> = {
	plain: {},
	everything: {
		command: "  node   server.js ",
		args: ["--port", "3000"],
		replicas: 3,
		auth: { username: "u", password: "p", serveraddress: "r" },
		resources: { memoryLimit: "268435456", shmSize: "64m" },
		mounts: [{ type: "volume", volumeName: "data", mountPath: "/data" }],
		ports: [
			{
				publishedPort: 8080,
				targetPort: 80,
				protocol: "tcp",
				publishMode: "ingress",
			},
			{
				publishedPort: 5353,
				targetPort: 53,
				protocol: "udp",
				publishMode: "host",
			},
		],
		swarm: {
			stopGracePeriodSwarm: 0,
			ulimitsSwarm: [{ Name: "nofile", Soft: 1024, Hard: 2048 }],
			labelsSwarm: [{ key: "traefik.enable", value: "true" }],
		},
	},
	blankCommand: { command: "   " },
	ownEndpoint: {
		swarm: { endpointSpecSwarm: { Mode: "dnsrr" }, stopGracePeriodSwarm: 9 },
		ports: [
			{ publishedPort: 1, targetPort: 2, protocol: "tcp", publishMode: "host" },
		],
	},
};

describe("application service spec", () => {
	for (const [name, over] of Object.entries(CASES)) {
		test(name, () => {
			golden(`spec-${name}`, buildServiceSpec({ ...base, ...over }));
		});
	}
});

const hostWith = (docker: ReturnType<typeof recordingDocker>) =>
	({ docker: () => docker.docker }) as unknown as Host;

describe("upsertApplicationService", () => {
	test("creates a missing service, with and without credentials", async () => {
		for (const name of ["plain", "everything"]) {
			const docker = recordingDocker((call) => {
				if (call === "getService(web-abc123).inspect") return dockerError(404);
				if (call === "listNodes") return [];
				return undefined;
			});
			const result = await upsertApplicationService(
				hostWith(docker),
				buildServiceSpec({ ...base, ...CASES[name] }),
			);
			golden(`create-${name}`, { result, calls: docker.calls });
		}
	});

	test("updates an existing service, keeping labels set elsewhere", async () => {
		for (const name of ["plain", "everything"]) {
			const docker = recordingDocker((call) => {
				if (call === "getService(web-abc123).inspect") {
					return {
						Version: { Index: 41 },
						Spec: {
							Labels: { outside: "1", "panara-cloud.service.id": "old" },
							TaskTemplate: { ForceUpdate: 4 },
							Mode: { Replicated: { Replicas: 1 } },
						},
					};
				}
				if (call === "listTasks") return [{ ID: "t1" }];
				return undefined;
			});
			const result = await upsertApplicationService(
				hostWith(docker),
				buildServiceSpec({ ...base, ...CASES[name] }),
			);
			golden(`update-${name}`, { result, calls: docker.calls });
		}
	});

	test("other inspect failures are not taken for a missing service", async () => {
		const docker = recordingDocker(() => dockerError(500));
		await expect(
			upsertApplicationService(hostWith(docker), buildServiceSpec(base)),
		).rejects.toThrow("HTTP 500");
	});
});

describe("waitForScheduling", () => {
	const failure = async (tasks: unknown[]) => {
		const host = {
			docker: () => ({ listTasks: async () => tasks }),
		} as unknown as Host;
		return waitForScheduling(host, "app", 2, 50).then(
			() => "settled",
			(error: Error) => error.message,
		);
	};

	test("messages", async () => {
		golden("scheduling", [
			await failure([
				{
					Spec: { ForceUpdate: 2 },
					DesiredState: "shutdown",
					Status: { State: "rejected" },
				},
			]),
			await failure([
				{
					Spec: { ForceUpdate: 2 },
					DesiredState: "running",
					Status: { State: "pending", Err: "no suitable node" },
				},
			]),
			await failure([
				{ DesiredState: "running", Status: { State: "running" } },
			]),
			await failure([
				{
					Spec: { ForceUpdate: 2 },
					DesiredState: "running",
					Status: { State: "pending" },
				},
			]),
			await failure([
				{
					Spec: { ForceUpdate: 2 },
					DesiredState: "running",
					Status: { State: "starting" },
				},
				{
					Spec: { ForceUpdate: 2 },
					DesiredState: "shutdown",
					Status: { State: "allocated" },
				},
			]),
			await failure([]),
		]);
	});
});
