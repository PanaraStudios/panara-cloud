import { describe, expect, test } from "vitest";
import {
	classifyStoredHealthCheckTest,
	healthCheckForDeploy,
	logDriverError,
	logDriverTrustError,
	logDriverTrustProblems,
	normalizeLogDriver,
	normalizeSwarmHealthCheck,
	normalizeSwarmHealthCheckTest,
	parseShmSize,
	sameHealthCheck,
	sameLogDriver,
	shmSizeError,
	storedHealthCheckWarning,
} from "./dockerSwarm";

describe("shared memory size", () => {
	test("parses docker units into bytes", () => {
		expect(parseShmSize("256m")).toBe(256 * 1024 * 1024);
		expect(parseShmSize("256M")).toBe(256 * 1024 * 1024);
		expect(parseShmSize("1g")).toBe(1024 ** 3);
		expect(parseShmSize("64mb")).toBe(64 * 1024 * 1024);
		expect(parseShmSize("1m")).toBe(1024 ** 2);
		expect(parseShmSize("1.5g")).toBe(1.5 * 1024 ** 3);
		expect(parseShmSize(" 268435456 ")).toBe(268435456);
		expect(parseShmSize("1t")).toBe(1024 ** 4);
	});

	test("rejects empty, zero, and non-sizes", () => {
		for (const value of ["", "0", "-1", "1.5", "12bytes", "mb", "0m"]) {
			expect(shmSizeError(value)).toMatch(/256m or 1g/);
			expect(() => parseShmSize(value)).toThrow(/256m or 1g/);
		}
	});

	test("rejects a size below 1 MiB or above 1 TiB", () => {
		for (const value of ["256b", "512K", "1023k", "2t", "1025g"]) {
			expect(shmSizeError(value)).toMatch(/between 1m and 1t/);
			expect(() => parseShmSize(value)).toThrow(/between 1m and 1t/);
		}
	});
});

describe("log driver", () => {
	test("accepts a driver name and key/value options", () => {
		expect(
			logDriverError({
				Name: "json-file",
				Options: [
					{ key: "max-size", value: "10m" },
					{ key: "max-file", value: "3" },
				],
			}),
		).toBeNull();
		expect(
			normalizeLogDriver({
				Name: " local ",
				Options: [
					{ key: "max-size", value: "10m" },
					{ key: "", value: "" },
				],
			}),
		).toEqual({
			Name: "local",
			Options: { "max-size": "10m" },
		});
	});

	test("an empty driver is the daemon default", () => {
		expect(normalizeLogDriver(undefined)).toBeUndefined();
		expect(normalizeLogDriver(null)).toBeUndefined();
		expect(normalizeLogDriver({ Name: "  " })).toBeUndefined();
	});

	test("untrusted requesters may only use json-file, local and none", () => {
		expect(logDriverTrustError({ Name: "syslog" })).toMatch(
			/json-file, local, or none/,
		);
		expect(
			logDriverTrustError({
				Name: "json-file",
				Options: [{ key: "splunk-url", value: "https://logs.example" }],
			}),
		).toMatch(/splunk-url is not available/);
		expect(
			logDriverTrustError({
				Name: "local",
				Options: [
					{ key: "max-size", value: "10m" },
					{ key: "compress", value: "true" },
				],
			}),
		).toBeNull();
		expect(logDriverTrustError(undefined)).toBeNull();
	});

	test("untrusted requesters may set max-buffer-size up to 64m", () => {
		const withBuffer = (value: string) => ({
			Name: "json-file",
			Options: [
				{ key: "mode", value: "non-blocking" },
				{ key: "max-buffer-size", value },
			],
		});
		for (const value of ["4m", "64m", "64MiB", "1048576"]) {
			expect(logDriverTrustError(withBuffer(value))).toBeNull();
		}
		for (const value of ["65m", "1g", "1p", "lots"]) {
			expect(logDriverTrustError(withBuffer(value))).toBe(
				"Log driver option max-buffer-size must be at most 64m",
			);
		}
		expect(logDriverTrustProblems(withBuffer("1g"))).toEqual([
			"log driver option max-buffer-size above 64m",
		]);
		expect(logDriverError(withBuffer("1g"))).toBeNull();
	});

	test("treats the same driver as unchanged when only option order differs", () => {
		const stored = {
			Name: "syslog",
			Options: [
				{ key: "syslog-address", value: "tcp://10.0.0.8:514" },
				{ key: "syslog-format", value: "rfc3164" },
			],
		};
		expect(
			sameLogDriver(stored, {
				Name: " syslog ",
				Options: [
					{ key: "syslog-format", value: "rfc3164" },
					{ key: "syslog-address", value: "tcp://10.0.0.8:514" },
					{ key: "", value: "" },
				],
			}),
		).toBe(true);
		expect(sameLogDriver(stored, { Name: "fluentd" })).toBe(false);
		expect(
			sameHealthCheck(
				{ Test: ["curl", "-f", "http://localhost/"], Interval: 1000 },
				{ Test: ["curl", "-f", "http://localhost/"], Interval: 1000 },
			),
		).toBe(true);
		expect(
			sameHealthCheck(
				{ Test: ["curl", "-f", "http://localhost/"] },
				{ Test: ["wget", "-q", "http://localhost/"] },
			),
		).toBe(false);
	});

	test("rejects control characters in the name and in option keys and values", () => {
		expect(logDriverError({ Name: "json-file\n" })).toMatch(
			/name cannot contain control/,
		);
		expect(
			logDriverError({
				Name: "json-file",
				Options: [{ key: "max-size\n", value: "10m" }],
			}),
		).toMatch(/option names cannot contain control/);
		expect(
			logDriverError({
				Name: "json-file",
				Options: [{ key: "max-size", value: "10m\n20m" }],
			}),
		).toMatch(/option values cannot contain control/);
	});

	test("rejects a bad name, a missing value, and a repeated option", () => {
		expect(logDriverError({ Name: "not a driver" })).toMatch(/json-file/);
		expect(
			logDriverError({
				Name: "json-file",
				Options: [{ key: "max-size", value: "" }],
			}),
		).toMatch(/need a value/);
		expect(
			logDriverError({
				Name: "json-file",
				Options: [
					{ key: "max-size", value: "10m" },
					{ key: "max-size", value: "20m" },
				],
			}),
		).toMatch(/twice/);
		expect(
			logDriverError({
				Name: "",
				Options: [{ key: "max-size", value: "10m" }],
			}),
		).toMatch(/before setting options/);
	});
});

describe("health check commands", () => {
	test("keeps CMD, CMD-SHELL and NONE", () => {
		expect(normalizeSwarmHealthCheckTest(["CMD", "curl", "-f", "/"])).toEqual([
			"CMD",
			"curl",
			"-f",
			"/",
		]);
		expect(
			normalizeSwarmHealthCheckTest(["cmd-shell", "wget -q http://localhost/"]),
		).toEqual(["CMD-SHELL", "wget -q http://localhost/"]);
		expect(normalizeSwarmHealthCheckTest(["NONE"])).toEqual(["NONE"]);
		expect(normalizeSwarmHealthCheckTest(["none"])).toEqual(["NONE"]);
	});

	test("parses a JSON array pasted into one field", () => {
		expect(
			normalizeSwarmHealthCheckTest([
				'["CMD","curl","-f","http://localhost:8080/"]',
			]),
		).toEqual(["CMD", "curl", "-f", "http://localhost:8080/"]);
		expect(normalizeSwarmHealthCheckTest(['["CMD","true"]'])).toEqual([
			"CMD",
			"true",
		]);
	});

	test("wraps a plain shell string, including a POSIX test", () => {
		expect(
			normalizeSwarmHealthCheckTest(["curl -f http://localhost/ || exit 1"]),
		).toEqual(["CMD-SHELL", "curl -f http://localhost/ || exit 1"]);
		expect(normalizeSwarmHealthCheckTest(["[ -f /tmp/ready ]"])).toEqual([
			"CMD-SHELL",
			"[ -f /tmp/ready ]",
		]);
		expect(
			normalizeSwarmHealthCheckTest(["[ -f /tmp/ready ] && exit 0"]),
		).toEqual(["CMD-SHELL", "[ -f /tmp/ready ] && exit 0"]);
		expect(normalizeSwarmHealthCheckTest(['[ "$A" = 1 ]'])).toEqual([
			"CMD-SHELL",
			'[ "$A" = 1 ]',
		]);
		expect(normalizeSwarmHealthCheckTest(["[[ -f /x ]]"])).toEqual([
			"CMD-SHELL",
			"[[ -f /x ]]",
		]);
	});

	test("strips a leading CMD or CMD-SHELL token pasted as one field", () => {
		expect(
			normalizeSwarmHealthCheckTest(["CMD-SHELL curl -f http://localhost/"]),
		).toEqual(["CMD-SHELL", "curl -f http://localhost/"]);
		expect(normalizeSwarmHealthCheckTest(["cmd curl -f /"])).toEqual([
			"CMD-SHELL",
			"curl -f /",
		]);
		expect(
			normalizeSwarmHealthCheckTest(["CMD curl -f http://localhost/"]),
		).toEqual(["CMD-SHELL", "curl -f http://localhost/"]);
		expect(
			normalizeSwarmHealthCheckTest(["CMD-SHELL [ -f /tmp/ready ] && exit 0"]),
		).toEqual(["CMD-SHELL", "[ -f /tmp/ready ] && exit 0"]);
	});

	test("a blank test stays unset so the image health check is kept", () => {
		expect(normalizeSwarmHealthCheckTest(undefined)).toBeUndefined();
		expect(normalizeSwarmHealthCheckTest([])).toBeUndefined();
		expect(normalizeSwarmHealthCheckTest([""])).toBeUndefined();
		expect(normalizeSwarmHealthCheckTest(["   "])).toBeUndefined();
		expect(normalizeSwarmHealthCheckTest(["", "  "])).toBeUndefined();
		expect(normalizeSwarmHealthCheck({ Test: [""] })).toBeUndefined();
		expect(normalizeSwarmHealthCheck({ Test: [] })).toBeUndefined();
		expect(normalizeSwarmHealthCheck(null)).toBeUndefined();
		expect(normalizeSwarmHealthCheckTest([""])).not.toEqual(["NONE"]);
	});

	test("keeps timing when the command is blank", () => {
		expect(
			normalizeSwarmHealthCheck({
				Test: [],
				Interval: 10_000_000_000,
				Retries: 3,
			}),
		).toEqual({ Interval: 10_000_000_000, Retries: 3 });
	});

	test("rejects every malformed pasted array and a bad instruction", () => {
		expect(() => normalizeSwarmHealthCheckTest(['["CMD",'])).toThrow(
			/JSON array of strings/,
		);
		expect(() => normalizeSwarmHealthCheckTest(['["CMD",42]'])).toThrow(
			/JSON array of strings/,
		);
		expect(() => normalizeSwarmHealthCheckTest(["[1]"])).toThrow(
			/JSON array of strings/,
		);
		expect(() => normalizeSwarmHealthCheckTest(['[["CMD"]]'])).toThrow(
			/JSON array of strings/,
		);
		expect(() => normalizeSwarmHealthCheckTest(["curl", "-f", "/"])).toThrow(
			/CMD, CMD-SHELL, or NONE/,
		);
		expect(() => normalizeSwarmHealthCheckTest(["NONE", "curl /"])).toThrow(
			/cannot be combined/,
		);
		expect(() => normalizeSwarmHealthCheckTest(["CMD"])).toThrow(
			/require a command/,
		);
		expect(() => normalizeSwarmHealthCheckTest(["CMD-SHELL", "  "])).toThrow(
			/require a command/,
		);
	});

	test("joins a CMD-SHELL command split across rows and drops blank rows", () => {
		expect(
			normalizeSwarmHealthCheckTest(["CMD-SHELL", "", "curl -f x"]),
		).toEqual(["CMD-SHELL", "curl -f x"]);
		expect(
			normalizeSwarmHealthCheckTest(["CMD-SHELL", "curl", "-f", "x"]),
		).toEqual(["CMD-SHELL", "curl -f x"]);
		expect(
			normalizeSwarmHealthCheckTest(["CMD-SHELL", " curl -f x ", "", ""]),
		).toEqual(["CMD-SHELL", "curl -f x"]);
		expect(
			normalizeSwarmHealthCheckTest(["CMD", "curl", "", "-f", "x"]),
		).toEqual(["CMD", "curl", "-f", "x"]);
		expect(normalizeSwarmHealthCheckTest(["CMD", "curl", "-f x", ""])).toEqual([
			"CMD",
			"curl",
			"-f x",
		]);
		expect(normalizeSwarmHealthCheckTest(["curl -f x", ""])).toEqual([
			"CMD-SHELL",
			"curl -f x",
		]);
		expect(normalizeSwarmHealthCheckTest(["NONE", "", " "])).toEqual(["NONE"]);
	});

	test("sends a stored check from before normalization unchanged", () => {
		const legacy = {
			Test: ["curl", "-f", "http://127.0.0.1/"],
			Interval: 5_000_000_000,
			Retries: 3,
		};
		expect(healthCheckForDeploy(legacy)).toEqual(legacy);
		expect(storedHealthCheckWarning(legacy)).toBe(
			'Docker does not run this health check: it starts with "curl" instead of CMD, CMD-SHELL, or NONE. It is sent unchanged; edit it in the health check settings to turn it on.',
		);
		expect(healthCheckForDeploy({ Test: ["echo", "ok"] })).toEqual({
			Test: ["echo", "ok"],
		});
		expect(
			healthCheckForDeploy({ Test: ["CMD", "true"], Timeout: 1_000_000_000 }),
		).toEqual({ Test: ["CMD", "true"], Timeout: 1_000_000_000 });
		expect(storedHealthCheckWarning({ Test: ["CMD", "true"] })).toBeNull();
		expect(
			storedHealthCheckWarning({ Test: ["CMD-SHELL", "true"] }),
		).toBeNull();
		expect(storedHealthCheckWarning(null)).toBeNull();
		// One field, or a lowercase instruction, was never run by Docker either.
		const pasted = { Test: ["CMD curl -f http://127.0.0.1/"], Interval: 1 };
		expect(healthCheckForDeploy(pasted)).toEqual(pasted);
		expect(storedHealthCheckWarning(pasted)).not.toBeNull();
		expect(healthCheckForDeploy({ Test: ["curl -f x"] })).toEqual({
			Test: ["curl -f x"],
		});
		expect(healthCheckForDeploy({ Test: ["cmd-shell", "true"] })).toEqual({
			Test: ["cmd-shell", "true"],
		});
		expect(healthCheckForDeploy({ Test: [" "], Interval: 1 })).toEqual({
			Interval: 1,
		});
	});

	test("sends a stored check a save would refuse unchanged, with a warning", () => {
		for (const Test of [["CMD-SHELL", ""], ["NONE", "x"], ["CMD"]]) {
			const stored = { Test, Interval: 5_000_000_000 };
			expect(() => healthCheckForDeploy(stored)).not.toThrow();
			expect(healthCheckForDeploy(stored)).toEqual(stored);
			expect(classifyStoredHealthCheckTest(Test).kind).toBe("invalid");
		}
		expect(storedHealthCheckWarning({ Test: ["CMD-SHELL", ""] })).toBe(
			'This health check is sent as saved, ["CMD-SHELL",""], but it is not valid now: CMD-SHELL health checks require a command. Edit it in the health check settings.',
		);
		expect(storedHealthCheckWarning({ Test: ["NONE", "x"] })).toMatch(
			/cannot be combined/,
		);
	});

	test("sends a stored check a save would reshape unchanged, with a warning", () => {
		const split = { Test: ["CMD-SHELL", "curl", "-f", "x"] };
		expect(healthCheckForDeploy(split)).toEqual(split);
		expect(storedHealthCheckWarning(split)).toBe(
			'This health check is sent as saved, ["CMD-SHELL","curl","-f","x"]. Saving it in the health check settings changes it to ["CMD-SHELL","curl -f x"].',
		);
		const blankFirst = { Test: ["CMD-SHELL", "", "curl -f x"] };
		expect(healthCheckForDeploy(blankFirst)).toEqual(blankFirst);
		expect(classifyStoredHealthCheckTest(blankFirst.Test)).toEqual({
			kind: "reshaped",
			normalized: ["CMD-SHELL", "curl -f x"],
		});
		// A trailing blank row runs the same command either way.
		expect(healthCheckForDeploy({ Test: ["CMD", "true", ""] })).toEqual({
			Test: ["CMD", "true"],
		});
		expect(storedHealthCheckWarning({ Test: ["CMD", "true", ""] })).toBeNull();
		expect(classifyStoredHealthCheckTest(["CMD", "true"])).toEqual({
			kind: "current",
		});
		expect(classifyStoredHealthCheckTest([" "])).toEqual({ kind: "unset" });
		expect(classifyStoredHealthCheckTest(["curl"])).toEqual({
			kind: "legacy",
		});
	});
});
