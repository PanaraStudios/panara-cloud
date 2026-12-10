import { describe, expect, test, vi } from "vitest";
import {
	dockerError,
	goldenFile,
	recordingDocker,
	recordingHost,
} from "../testing/golden";
import {
	CADVISOR_SERVICE_NAME,
	cadvisorServiceSettings,
	readVectorServices,
	reconcileVectorAgent,
	removeVectorAgent,
	VECTOR_IMAGE,
	VECTOR_SERVICE_NAME,
	vectorServiceSettings,
} from "./vector";

vi.mock("node:crypto", async (original) => ({
	...(await original<typeof import("node:crypto")>()),
	randomBytes: (size: number) => Buffer.alloc(size, 0xcd),
}));

const golden = goldenFile(`${__dirname}/vectorServices.golden.json`);

const DIGEST = "sha256:1111";

// Docker with the given services already deployed (by name → inspect body).
const dockerWith = (
	services: Record<string, unknown>,
	extra: (call: string) => unknown = () => undefined,
) =>
	recordingDocker((call) => {
		if (call.endsWith(".inspect") && call.startsWith("getImage(")) {
			const ref = call.slice("getImage(".length, call.indexOf(")"));
			return { RepoDigests: [`${ref.split(":")[0]}@${DIGEST}`] };
		}
		const service = /^getService\((.+)\)\.inspect$/.exec(call)?.[1];
		if (service) return services[service] ?? dockerError(404);
		if (call === "listContainers") return [{ Id: "c1" }, { Id: "c2" }];
		return extra(call);
	});

const hostWith = (docker: ReturnType<typeof recordingDocker>["docker"]) => {
	const recorded = recordingHost();
	return { ...recorded, host: { ...recorded.host, docker: () => docker } };
};

test("service specs", () => {
	golden("vector-settings", vectorServiceSettings("vector@sha256:1"));
	golden("cadvisor-settings", cadvisorServiceSettings("cadvisor@sha256:2"));
});

describe("reconcile", () => {
	test("first deploy creates both services and writes the config", async () => {
		const docker = dockerWith({}, (call) =>
			call === "getContainer(c2).kill" ? dockerError(409) : undefined,
		);
		const { host, commands } = hostWith(docker.docker);
		const log = vi.fn();
		await reconcileVectorAgent(
			host,
			{ configYaml: "sources: {}\n", metrics: true, secrets: [] },
			log,
		);
		golden("first-deploy-docker", docker.calls);
		golden("first-deploy-commands", commands);
		golden("first-deploy-log", log.mock.calls);
	});

	test("a running deploy is updated, forced only when its spec changed", async () => {
		const current = (settings: ReturnType<typeof vectorServiceSettings>) => ({
			Version: { Index: 41 },
			Spec: {
				...settings,
				TaskTemplate: { ...settings.TaskTemplate, ForceUpdate: 2 },
			},
		});
		const vector = vectorServiceSettings(`${VECTOR_IMAGE}@${DIGEST}`);
		const cadvisor = cadvisorServiceSettings("ghcr.io/google/cadvisor@old");
		const docker = dockerWith({
			[VECTOR_SERVICE_NAME]: current(vector),
			[CADVISOR_SERVICE_NAME]: current(cadvisor),
		});
		const { host } = hostWith(docker.docker);
		const log = vi.fn();
		await reconcileVectorAgent(
			host,
			{ configYaml: "sources: {}\n", metrics: true, secrets: [] },
			log,
		);
		const updates = docker.calls.filter((c) => c.call.endsWith(".update"));
		expect(updates.map((c) => c.call)).toEqual([
			`getService(${VECTOR_SERVICE_NAME}).update`,
			`getService(${CADVISOR_SERVICE_NAME}).update`,
		]);
		golden("update-docker", docker.calls);
		golden("update-log", log.mock.calls);
	});

	test("metrics off removes cAdvisor; a create race is tolerated", async () => {
		const docker = dockerWith({}, (call) => {
			if (call === "createService") return dockerError(409);
			if (call === `getService(${CADVISOR_SERVICE_NAME}).remove`) {
				return dockerError(404);
			}
			return undefined;
		});
		const { host } = hostWith(docker.docker);
		const log = vi.fn();
		await reconcileVectorAgent(
			host,
			{ configYaml: "x", metrics: false, secrets: [] },
			log,
		);
		golden("metrics-off-docker", docker.calls);
		golden("metrics-off-log", log.mock.calls);
	});

	test("unexpected Docker errors propagate", async () => {
		const docker = dockerWith({}, (call) =>
			call === "getContainer(c1).kill" ? dockerError(500) : undefined,
		);
		const { host } = hostWith(docker.docker);
		await expect(
			reconcileVectorAgent(
				host,
				{ configYaml: "x", metrics: false, secrets: [] },
				() => {},
			),
		).rejects.toThrow("HTTP 500");
	});
});

test("removing the agent keeps going when cAdvisor won't go", async () => {
	const docker = dockerWith({}, (call) =>
		call === `getService(${CADVISOR_SERVICE_NAME}).remove`
			? dockerError(500)
			: undefined,
	);
	const { host, commands } = hostWith(docker.docker);
	const log = vi.fn();
	await removeVectorAgent(host, log);
	golden("remove-docker", docker.calls);
	golden("remove-commands", commands);
	golden("remove-log", log.mock.calls);
});

test("service states", async () => {
	const docker = dockerWith(
		{ [VECTOR_SERVICE_NAME]: {}, [CADVISOR_SERVICE_NAME]: {} },
		(call) =>
			call === "listTasks" ? [{ Status: { State: "running" } }] : undefined,
	);
	const { host } = hostWith(docker.docker);
	expect(await readVectorServices(host)).toEqual({
		vector: "running",
		cadvisor: "running",
	});
	golden("states-docker", docker.calls);
	const idle = dockerWith({ [VECTOR_SERVICE_NAME]: {} }, (call) =>
		call === "listTasks" ? [{ Status: { State: "pending" } }] : undefined,
	);
	expect(await readVectorServices(hostWith(idle.docker).host)).toEqual({
		vector: "not-running",
		cadvisor: "stopped",
	});
});
