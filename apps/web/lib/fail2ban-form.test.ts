import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Fail2banFormValues,
	fail2banConfig,
	fail2banSchema,
	fail2banValues,
} from "./fail2ban-form.ts";

const issues = (values: Partial<Fail2banFormValues>) => {
	const result = fail2banSchema.safeParse({
		...fail2banValues(undefined),
		...values,
	});
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("stored settings become form values without the panel's own IPs", () => {
	assert.deepEqual(
		fail2banValues(
			{
				bantime: -1,
				findtime: 900,
				maxretry: 3,
				ignoreip: ["10.0.0.1", "203.0.113.10", "198.51.100.0/24"],
			},
			["10.0.0.1"],
		),
		{
			permanentBan: "permanent",
			bantimeMinutes: "60",
			findtimeMinutes: "15",
			maxretry: "3",
			ignoreip: "203.0.113.10\n198.51.100.0/24",
		},
	);
	assert.deepEqual(fail2banValues(undefined), {
		permanentBan: "temporary",
		bantimeMinutes: "60",
		findtimeMinutes: "10",
		maxretry: "5",
		ignoreip: "",
	});
});

test("the config sent is in seconds, -1 for a permanent ban", () => {
	assert.deepEqual(fail2banConfig(fail2banValues(undefined)), {
		bantime: 3600,
		findtime: 600,
		maxretry: 5,
		ignoreip: [],
	});
	assert.equal(
		fail2banConfig({ ...fail2banValues(undefined), permanentBan: "permanent" })
			.bantime,
		-1,
	);
	assert.deepEqual(
		fail2banConfig({
			...fail2banValues(undefined),
			ignoreip: " 203.0.113.10\n\n198.51.100.0/24 ",
		}).ignoreip,
		["203.0.113.10", "198.51.100.0/24"],
	);
});

test("numbers and addresses are checked; the ban time only when temporary", () => {
	assert.deepEqual(issues({}), {});
	assert.ok(issues({ maxretry: "0" }).maxretry);
	assert.ok(issues({ findtimeMinutes: "1.5" }).findtimeMinutes);
	assert.ok(issues({ bantimeMinutes: "" }).bantimeMinutes);
	assert.deepEqual(
		issues({ bantimeMinutes: "", permanentBan: "permanent" }),
		{},
	);
	assert.ok(issues({ ignoreip: "203.0.113.10\nnot-an-ip" }).ignoreip);
});
