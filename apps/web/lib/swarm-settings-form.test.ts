import assert from "node:assert/strict";
import { test } from "node:test";
import "./zod-messages.ts";
import {
	clusterInput,
	clusterValues,
	customizedSwarmSections,
	endpointPortsNote,
	endpointSpecInput,
	healthCheckInput,
	healthCheckValues,
	isSwarmSettingSet,
	labelsInput,
	labelsSchema,
	logDriverInput,
	logDriverSchema,
	modeInput,
	modeValues,
	nanosFromSeconds,
	networkInput,
	networkValues,
	placementInput,
	placementValues,
	restartPolicyInput,
	restartPolicyValues,
	secondsText,
	stopGracePeriodInput,
	stopGracePeriodValues,
	updateConfigInput,
	updateConfigSchema,
	updateConfigValues,
} from "./swarm-settings-form.ts";

test("durations are typed in seconds and sent in nanoseconds", () => {
	assert.equal(secondsText(30_000_000_000), "30");
	assert.equal(secondsText(1_500_000_000), "1.5");
	assert.equal(secondsText(undefined), "");
	assert.equal(nanosFromSeconds("10"), 10_000_000_000);
	assert.equal(nanosFromSeconds("0.1"), 100_000_000);
	assert.equal(nanosFromSeconds(" "), undefined);
	for (const nanos of [1, 999, 1_234_567_891, 120_000_000_000]) {
		assert.equal(nanosFromSeconds(secondsText(nanos)), nanos);
	}
	assert.deepEqual(stopGracePeriodValues(30_000_000_000), { seconds: "30" });
	assert.equal(stopGracePeriodInput({ seconds: "120" }), 120_000_000_000);
	assert.equal(stopGracePeriodInput({ seconds: "" }), null);
});

test("an empty section is sent as null, which clears it", () => {
	assert.equal(restartPolicyInput(restartPolicyValues(null)), null);
	assert.equal(placementInput(placementValues(null)), null);
	assert.equal(updateConfigInput(updateConfigValues(null)), null);
	assert.equal(modeInput(modeValues(null)), null);
	assert.equal(networkInput(networkValues(null)), null);
	assert.equal(labelsInput({ labels: [] }), null);
	assert.equal(endpointSpecInput({ mode: "" }, null), null);
	assert.equal(logDriverInput({ name: " ", options: [] }), null);
	assert.equal(healthCheckInput(healthCheckValues(null)), null);
});

test("stored settings come back unchanged", () => {
	const restart = {
		Condition: "on-failure",
		Delay: 5_000_000_000,
		MaxAttempts: 3,
	};
	assert.deepEqual(restartPolicyInput(restartPolicyValues(restart)), {
		...restart,
		Window: undefined,
	});
	const placement = {
		Constraints: ["node.role==manager"],
		Preferences: [{ Spread: { SpreadDescriptor: "node.labels.zone" } }],
		MaxReplicas: 2,
		Platforms: [{ Architecture: "amd64", OS: "linux" }],
	};
	assert.deepEqual(placementInput(placementValues(placement)), placement);
	const update = {
		Parallelism: 2,
		Delay: 10_000_000_000,
		FailureAction: "rollback",
		Monitor: 5_000_000_000,
		MaxFailureRatio: 0.1,
		Order: "start-first",
	};
	assert.deepEqual(updateConfigInput(updateConfigValues(update)), update);
	assert.deepEqual(modeInput(modeValues({ Replicated: { Replicas: 3 } })), {
		Replicated: { Replicas: 3 },
	});
	assert.deepEqual(modeInput(modeValues({ Global: {} })), { Global: {} });
	const networks = [
		{
			Target: "backend",
			Aliases: ["api", "web"],
			DriverOpts: [{ key: "com.docker.network.driver.mtu", value: "1500" }],
		},
	];
	assert.deepEqual(networkInput(networkValues(networks)), networks);
});

test("update config needs parallelism and order once anything is set", () => {
	const empty = updateConfigValues(null);
	assert.equal(updateConfigSchema.safeParse(empty).success, true);
	const partial = updateConfigSchema.safeParse({ ...empty, delay: "5" });
	assert.equal(partial.success, false);
	assert.deepEqual(
		partial.error?.issues.map((issue) => issue.path.join(".")).sort(),
		["order", "parallelism"],
	);
	assert.equal(
		updateConfigSchema.safeParse({ ...empty, maxFailureRatio: "2" }).success,
		false,
	);
});

test("rows that are half filled are pointed out, not dropped", () => {
	const result = labelsSchema.safeParse({ labels: [{ key: "a", value: "" }] });
	assert.equal(result.success, false);
	assert.equal(
		result.error?.issues[0]?.message,
		"Enter the value, or remove the label",
	);
	assert.deepEqual(
		networkInput({
			networks: [
				{ target: "net", aliases: "", driverOpts: [{ key: " ", value: "x" }] },
			],
		}),
		[{ Target: "net", Aliases: undefined, DriverOpts: undefined }],
	);
});

test("log driver: options need a driver, and a limited member gets the safe ones", () => {
	const noName = logDriverSchema(false).safeParse({
		name: "",
		options: [{ key: "max-size", value: "10m" }],
	});
	assert.equal(noName.success, false);
	assert.equal(
		noName.error?.issues[0]?.message,
		"Choose a log driver before setting options",
	);
	assert.equal(
		logDriverSchema(true).safeParse({ name: "syslog", options: [] }).success,
		false,
	);
	assert.equal(
		logDriverSchema(false).safeParse({ name: "syslog", options: [] }).success,
		true,
	);
	assert.deepEqual(
		logDriverInput({
			name: " json-file ",
			options: [
				{ key: " max-size ", value: "10m" },
				{ key: "", value: "" },
			],
		}),
		{ Name: "json-file", Options: [{ key: "max-size", value: "10m" }] },
	);
});

test("health check: a pasted shell command becomes CMD-SHELL", () => {
	const values = {
		...healthCheckValues(null),
		test: [{ value: "curl -f http://localhost/health" }],
		retries: "3",
	};
	assert.deepEqual(healthCheckInput(values), {
		Interval: undefined,
		Timeout: undefined,
		StartPeriod: undefined,
		Retries: 3,
		Test: ["CMD-SHELL", "curl -f http://localhost/health"],
	});
	assert.throws(() =>
		healthCheckInput({
			...values,
			test: [{ value: "CMD-SHELL" }, { value: "" }],
		}),
	);
});

test("how many sections are customized", () => {
	assert.equal(customizedSwarmSections(null), 0);
	assert.equal(
		customizedSwarmSections({
			labelsSwarm: [],
			logDriverSwarm: { Name: "" },
			stopGracePeriodSwarm: 0,
			modeSwarm: { Global: {} },
			placementSwarm: undefined,
		}),
		2,
	);
});

test("replicas and registry", () => {
	assert.deepEqual(clusterValues({ replicas: null, registryId: undefined }), {
		replicas: "1",
		registryId: "none",
	});
	assert.deepEqual(clusterInput({ replicas: "3", registryId: "none" }), {
		replicas: 3,
		registryId: undefined,
	});
	assert.deepEqual(clusterInput({ replicas: "2", registryId: "abc" }), {
		replicas: 2,
		registryId: "abc",
	});
});

const IMPORTED_PORTS = [
	{
		Protocol: "tcp",
		TargetPort: 80,
		PublishedPort: 8080,
		PublishMode: "ingress",
	},
	{ Protocol: "udp", TargetPort: 53, PublishedPort: 5353 },
];

test("endpoint spec: saving the mode keeps the stored ports", () => {
	assert.deepEqual(
		endpointSpecInput(
			{ mode: "dnsrr" },
			{ Mode: "vip", Ports: IMPORTED_PORTS },
		),
		{ Mode: "dnsrr", Ports: IMPORTED_PORTS },
	);
});

test("endpoint spec: clearing the mode keeps the stored ports", () => {
	assert.deepEqual(
		endpointSpecInput({ mode: "" }, { Mode: "vip", Ports: IMPORTED_PORTS }),
		{ Ports: IMPORTED_PORTS },
	);
});

test("endpoint spec: clearing without ports clears the setting", () => {
	assert.equal(endpointSpecInput({ mode: "" }, { Mode: "vip" }), null);
	assert.equal(
		endpointSpecInput({ mode: "" }, { Mode: "vip", Ports: [] }),
		null,
	);
});

test("endpoint spec: the mode alone is sent without ports", () => {
	assert.deepEqual(endpointSpecInput({ mode: "vip" }, null), { Mode: "vip" });
	assert.deepEqual(endpointSpecInput({ mode: "vip" }, { Ports: [] }), {
		Mode: "vip",
	});
});

test("endpoint spec: ports alone count as a setting and are said once", () => {
	assert.equal(isSwarmSettingSet({ Ports: IMPORTED_PORTS }), true);
	assert.equal(isSwarmSettingSet({ Ports: [] }), false);
	assert.equal(
		customizedSwarmSections({ endpointSpecSwarm: { Ports: IMPORTED_PORTS } }),
		1,
	);
	assert.equal(
		customizedSwarmSections({ endpointSpecSwarm: { Ports: [] } }),
		0,
	);
	assert.equal(
		endpointPortsNote({ Ports: IMPORTED_PORTS }),
		"2 published ports from an import are kept.",
	);
	assert.equal(
		endpointPortsNote({ Ports: [IMPORTED_PORTS[0]!] }),
		"1 published port from an import is kept.",
	);
	assert.equal(endpointPortsNote({ Mode: "vip" }), null);
});
