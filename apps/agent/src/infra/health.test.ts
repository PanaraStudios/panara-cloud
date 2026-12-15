import { afterEach, expect, test, vi } from "vitest";
import {
	dockerError,
	goldenFile,
	recordingDocker,
	recordingHost,
} from "../testing/golden";
import { getServerHealth, getSubnetCapacity } from "./health";

const golden = goldenFile(`${__dirname}/health.golden.json`);

afterEach(() => {
	vi.useRealTimers();
});

const b64 = (text: string) => Buffer.from(text).toString("base64");

const NETWORKS = [
	{
		Name: "bridge",
		Driver: "bridge",
		IPAM: { Config: [{ Subnet: "172.17.0.0/16" }] },
	},
	{
		Name: "panara-cloud-network",
		Driver: "overlay",
		IPAM: { Config: [{ Subnet: "fd00::/64" }, { Subnet: "10.0.1.0/24" }] },
	},
	{
		Name: "tiny",
		Driver: "bridge",
		IPAM: { Config: [{ Subnet: "10.9.0.0/31" }] },
	},
	{ Name: "gone", Driver: "overlay", IPAM: {} },
	{ Name: "host", Driver: "host" },
];

const healthHost = (output: string, networks: unknown = NETWORKS) => {
	const docker = recordingDocker((call) => {
		if (call === "listNetworks") return networks;
		if (call === "getNetwork(bridge).inspect") {
			return { Containers: { a: {}, b: {} } };
		}
		if (call === "getNetwork(panara-cloud-network).inspect") {
			return {
				Containers: Object.fromEntries([...Array(200)].map((_, i) => [i, {}])),
			};
		}
		if (call === "getNetwork(gone).inspect") return dockerError(404);
		return {};
	});
	const recorded = recordingHost(() => output);
	return {
		...recorded,
		docker,
		host: { ...recorded.host, docker: () => docker.docker },
	};
};

const OUTPUT = `noise\n${JSON.stringify({
	containerCount: 12,
	serviceCount: "3",
	memTotalBytes: 8_000_000_000,
	memUsedBytes: "x",
	cpuCount: 4,
	inotifyMaxWatches: 65536,
	inotifyMaxInstances: 128,
	inotifyMaxQueuedEvents: 16384,
	inotifyCurrentInstances: 40,
	inotifyPersistedCount: 1,
	diskTotalBytes: 100,
	diskUsedBytes: 50,
	networkCount: 5,
	daemonConfigBase64: b64('[{"Base":"10.0.0.0/8","Size":24}]\n'),
	daemonErrorsBase64: b64("  oom killed \n\ninotify limit\n"),
	daemonLogsFromEpoch: 1000,
	daemonLogsToEpoch: 87400,
})}\n`;

test("health script and report", async () => {
	vi.useFakeTimers({ now: new Date("2026-03-01T00:00:00Z") });
	const { host, commands, docker } = healthHost(OUTPUT);
	golden("report", await getServerHealth(host));
	golden("script-24h", commands[0]);
	golden("network-calls", docker.calls);
	await getServerHealth(host, 500);
	await getServerHealth(host, 0.5);
	golden("script-clamped", commands.slice(1).join("\n----\n"));
});

test("unreadable parts of the report", async () => {
	vi.useFakeTimers({ now: new Date("2026-03-01T00:00:00Z") });
	const broken = healthHost(
		'{"daemonConfigBase64":"bm90IGpzb24=","daemonLogsToEpoch":0}',
		dockerError(500),
	);
	golden("report-partial", await getServerHealth(broken.host));
	const none = healthHost("no json here");
	await expect(getServerHealth(none.host)).rejects.toThrow(
		"Could not parse server health output",
	);
});

test("subnet capacity", () => {
	expect(
		[
			undefined,
			"10.0.0.0/24",
			"10.0.0.0/31",
			"10.0.0.0/32",
			"10.0.0.0/8",
			"x/33",
			"10.0.0.0",
		].map(getSubnetCapacity),
	).toEqual([null, 254, 0, 0, 16777214, null, null]);
});
