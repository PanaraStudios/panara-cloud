import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type NetworkFormValues,
	networkDefaults,
	networkInput,
	networkSchema,
} from "./network-form.ts";

const issues = (values: Partial<NetworkFormValues>) => {
	const result = networkSchema.safeParse({ ...networkDefaults, ...values });
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("a network needs a name and an address family", () => {
	assert.equal(issues({}).name, "Enter a name for the network");
	assert.equal(
		issues({ name: "edge", enableIPv4: false }).enableIPv4,
		"Turn on IPv4, IPv6 or both",
	);
	assert.deepEqual(issues({ name: "edge" }), {});
});

test("the MTU is empty or a number from 68 to 65535", () => {
	assert.equal(issues({ name: "a", mtu: "" }).mtu, undefined);
	assert.equal(issues({ name: "a", mtu: "1500" }).mtu, undefined);
	assert.equal(
		issues({ name: "a", mtu: "40" }).mtu,
		"Use a number from 68 to 65535",
	);
	assert.equal(
		issues({ name: "a", mtu: "1.5" }).mtu,
		"Use a number from 68 to 65535",
	);
});

test("a gateway or range needs its subnet", () => {
	assert.equal(
		issues({
			name: "a",
			ipamConfig: [{ subnet: "", ipRange: "", gateway: "10.0.0.1" }],
		})["ipamConfig.0.subnet"],
		"Enter the subnet the gateway and range belong to",
	);
});

test("empty values are left out of what is sent", () => {
	assert.deepEqual(
		networkInput({
			...networkDefaults,
			name: "edge",
			mtu: "1400",
			ipamDriver: "  ",
			ipamConfig: [{ subnet: "172.20.0.0/16", ipRange: "", gateway: "" }],
		}),
		{
			name: "edge",
			driver: "bridge",
			internal: false,
			attachable: false,
			enableIPv4: true,
			enableIPv6: false,
			mtu: 1400,
			ipamDriver: undefined,
			ipamConfig: [
				{ subnet: "172.20.0.0/16", gateway: undefined, ipRange: undefined },
			],
		},
	);
});
