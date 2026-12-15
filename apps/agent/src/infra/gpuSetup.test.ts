import { describe, test } from "vitest";
import { goldenFile, recordingHost } from "../testing/golden";
import {
	checkGpuStatus,
	mergeDaemonConfig,
	parseGpuStatus,
	setupGpu,
	validateGpuPrerequisites,
} from "./gpu";

const golden = goldenFile(`${__dirname}/gpuSetup.golden.json`);

const report = (fields: {
	driver?: string[];
	runtime?: string[];
	swarm?: string[];
}) =>
	[
		"<<driver",
		...(fields.driver ?? []),
		"<<runtime",
		...(fields.runtime ?? []),
		"<<swarm",
		...(fields.swarm ?? []),
	].join("\n");

const READY = report({
	driver: [
		"version=550.54.14",
		"count=2",
		"info=NVIDIA A10, 23028 MiB",
		"cuda=CUDA Version                              : 12.4",
	],
	runtime: [
		"binary=/usr/bin/nvidia-container-runtime",
		'runtimes={"runc":{}}',
		"default=runc",
	],
	swarm: ["node=node-1", "resources=null"],
});

const CONFIGURED = report({
	driver: ["version=550", "count=1", "info=T4,", "cuda="],
	runtime: ["binary=/usr/bin/x", 'runtimes={"nvidia":{}}', "default=nvidia"],
	swarm: [
		"node=node-1",
		'resources=[{"NamedResourceSpec":{"Kind":"x"}},{"DiscreteResourceSpec":{"Kind":"GPU","Value":2}},{"DiscreteResourceSpec":{"Kind":"gpu","Value":5}}]',
	],
});

const OUTPUTS: Record<string, string> = {
	none: report({}),
	noDriverButCount: report({ driver: ["version=", "count=3", "info=X, Y"] }),
	ready: READY,
	configured: CONFIGURED,
	badJson: report({
		driver: ["version=1", "count=x"],
		runtime: ["runtimes={bad", "default=nvidia"],
		swarm: ["resources=[{bad"],
	}),
	zeroGpu: report({
		swarm: ['resources=[{"DiscreteResourceSpec":{"Kind":"gpu","Value":0}}]'],
	}),
};

describe("GPU status", () => {
	test("parsed reports", () => {
		golden(
			"parsed",
			Object.fromEntries(
				Object.entries(OUTPUTS).map(([name, output]) => [
					name,
					parseGpuStatus(output),
				]),
			),
		);
	});

	test("the status script", async () => {
		const { host, commands } = recordingHost(() => READY);
		golden("check", { status: await checkGpuStatus(host), commands });
	});

	test("prerequisites", () => {
		golden(
			"prerequisites",
			Object.entries(OUTPUTS).map(([name, output]) => {
				try {
					return [name, validateGpuPrerequisites(parseGpuStatus(output))];
				} catch (error) {
					return [name, (error as Error).message];
				}
			}),
		);
	});
});

describe("daemon.json", () => {
	test("merged configs", () => {
		const inputs: [string | null, number][] = [
			[null, 1],
			["", 2],
			["  \n", 2],
			[
				'{"log-driver":"json-file","runtimes":{"crun":{"path":"crun"}},"node-generic-resources":["GPU=1","gpu=4","NVIDIA-GPU=x",3],"default-runtime":"runc"}',
				4,
			],
			['{"runtimes":null,"node-generic-resources":"GPU=1"}', 0],
		];
		golden(
			"daemon",
			inputs.map(([current, gpus]) => mergeDaemonConfig(current, gpus)),
		);
		const refused = ["[1]", "null", '"x"', "{not json"].map((text) => {
			try {
				return mergeDaemonConfig(text, 1);
			} catch (error) {
				return (error as Error).message;
			}
		});
		golden("daemon-refused", refused);
	});
});

describe("setupGpu", () => {
	const run = async (outputs: string[], daemon: string | null) => {
		const lines: string[] = [];
		let reads = 0;
		const { host, commands } = recordingHost((command) =>
			command.includes("<<driver") ? (outputs[reads++] ?? "") : "",
		);
		host.readFile = async () => daemon;
		const result = await setupGpu(
			host,
			{ line: (text) => lines.push(text) },
			{ restartWaitMs: 0 },
		).then(
			(status) => status,
			(error: Error) => error.message,
		);
		return { result, lines, commands };
	};

	test("configures a ready host", async () => {
		golden("setup-ready", await run([READY, CONFIGURED], '{"a":1}'));
	});

	test("leaves a configured host alone", async () => {
		golden("setup-configured", await run([CONFIGURED], null));
	});

	test("fails when Swarm doesn't see the GPUs afterwards", async () => {
		golden("setup-unseen", await run([READY, READY], null));
	});

	test("refuses a host without a driver", async () => {
		golden("setup-refused", await run([OUTPUTS.none], null));
	});
});
