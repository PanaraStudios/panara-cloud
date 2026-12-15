import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	type DockerCall,
	dockerError,
	goldenFile,
	recordingDocker,
	recordingHost,
} from "../testing/golden";
import {
	ensureNetwork,
	removeSandboxContainer,
	SandboxExitedError,
	type SandboxSpec,
	setSandboxTimeout,
	startSandboxContainer,
} from "./sandbox";

const golden = goldenFile(`${__dirname}/sandboxStart.golden.json`);

// The workdir's tar entry carries the current time.
beforeEach(() => {
	vi.useFakeTimers({ now: new Date("2026-03-01T00:00:00Z"), toFake: ["Date"] });
});

afterEach(() => {
	vi.useRealTimers();
});

const SPEC: SandboxSpec & { user: string } = {
	sandboxId: "sb1",
	organizationId: "org1",
	image: "node:22-alpine",
	cpu: 0.5,
	memoryMb: 512,
	pidsLimit: 256,
	networkMode: "isolated",
	env: "A=1",
	workdir: "/home/app/work",
	timeoutMs: 300_000,
	deadlineAt: 1_800_000_000_000,
	runtime: null,
	user: "1000:1001",
};

type Scenario = {
	network?: unknown;
	running?: boolean;
	copyFails?: boolean;
	imagePresent?: boolean;
};

const sandboxHost = (scenario: Scenario = {}) => {
	const docker = recordingDocker((call) => {
		if (call.startsWith("getNetwork(") && call.endsWith(".inspect")) {
			return scenario.network ?? dockerError(404);
		}
		if (call === "createContainer") {
			const container =
				(method: string, result: unknown) =>
				async (...methodArgs: unknown[]) => {
					docker.calls.push({ call: `container.${method}`, args: methodArgs });
					if (result instanceof Error) throw result;
					return result;
				};
			return {
				id: "c0ffee",
				start: container("start", undefined),
				inspect: container("inspect", {
					State: { Running: scenario.running ?? true },
				}),
				remove: container("remove", undefined),
			};
		}
		return undefined;
	});
	const inputs: string[] = [];
	const recorded = recordingHost((command, options) => {
		if (options?.input) inputs.push(options.input);
		if (command.startsWith("docker image inspect")) {
			return { code: scenario.imagePresent === false ? 1 : 0, output: "" };
		}
		if (command.includes("docker cp") && scenario.copyFails) {
			return { code: 1, output: "no space left\n" };
		}
		return "";
	});
	return {
		docker,
		inputs,
		...recorded,
		host: { ...recorded.host, docker: () => docker.docker },
	};
};

const trace = (
	calls: DockerCall[],
	commands: string[],
	inputs: string[],
	log: string[],
) => ({ docker: calls, commands, inputs, log });

describe("starting a sandbox", () => {
	test("pulls a missing image, creates the network and the workdir", async () => {
		const { host, docker, commands, inputs } = sandboxHost({
			imagePresent: false,
		});
		const log: string[] = [];
		expect(
			await startSandboxContainer(host, SPEC, (line) => log.push(line)),
		).toBe("c0ffee");
		golden("start-full", trace(docker.calls, commands, inputs, log));
	});

	test("a workdir right under / and an existing image", async () => {
		const { host, docker, commands, inputs } = sandboxHost({
			network: {
				Options: { "com.docker.network.bridge.enable_icc": "false" },
			},
		});
		await startSandboxContainer(
			host,
			{ ...SPEC, workdir: "/work", networkMode: "internet", user: "7" },
			() => {},
		);
		await startSandboxContainer(host, { ...SPEC, workdir: "/" }, () => {});
		golden("start-short-workdirs", trace(docker.calls, commands, inputs, []));
	});

	test("a container that exits at once is removed", async () => {
		const { host, docker } = sandboxHost({ running: false });
		await expect(startSandboxContainer(host, SPEC, () => {})).rejects.toThrow(
			SandboxExitedError,
		);
		await expect(startSandboxContainer(host, SPEC, () => {})).rejects.toThrow(
			"The container exited right after starting. Sandbox images must include sh, sleep and date.",
		);
		expect(docker.calls.at(-1)).toEqual({
			call: "container.remove",
			args: [{ force: true }],
		});
	});

	test("a workdir that can't be made is reported and the container removed", async () => {
		const { host, docker } = sandboxHost({ copyFails: true });
		await expect(startSandboxContainer(host, SPEC, () => {})).rejects.toThrow(
			"Could not create /home/app/work: no space left",
		);
		expect(docker.calls.at(-1)?.call).toBe("container.remove");
	});
});

describe("the sandbox network", () => {
	test("an open network that is unused is replaced", async () => {
		const { docker } = sandboxHost({
			network: { Options: {}, Containers: {} },
		});
		expect(await ensureNetwork(docker.docker, "internet")).toBe(
			"panara-cloud-sandboxes",
		);
		golden("network-replaced", docker.calls);
	});

	test("an open network in use is refused", async () => {
		const { docker } = sandboxHost({
			network: { Options: {}, Containers: { x: {} } },
		});
		await expect(ensureNetwork(docker.docker, "isolated")).rejects.toThrow(
			"Network panara-cloud-sandboxes-isolated allows traffic between containers and is in use",
		);
	});

	test("a create race and other errors", async () => {
		const raced = recordingDocker((call) =>
			call.endsWith(".inspect")
				? dockerError(404)
				: call === "createNetwork"
					? dockerError(409)
					: undefined,
		);
		expect(await ensureNetwork(raced.docker, "isolated")).toBe(
			"panara-cloud-sandboxes-isolated",
		);
		const broken = recordingDocker((call) =>
			call.endsWith(".inspect") ? dockerError(500) : undefined,
		);
		await expect(ensureNetwork(broken.docker, "isolated")).rejects.toThrow(
			"HTTP 500",
		);
	});
});

test("stopping and timing out a sandbox", async () => {
	const { host, commands } = sandboxHost();
	await removeSandboxContainer(host, "sb1");
	await setSandboxTimeout(host, "c0ffee", 90_500);
	golden("stop-and-timeout", commands);
});
