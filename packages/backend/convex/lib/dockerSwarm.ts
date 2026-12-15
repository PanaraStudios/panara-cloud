// Shared by the panel (validation and preview) and the agent (the spec it
// sends). No Convex imports: the web app bundles this file.

const SHM_MESSAGE = "Shared memory size must look like 256m or 1g";
const SHM_RANGE = "Shared memory size must be between 1m and 1t";
const SHM_MIN = 1024 ** 2;
const SHM_MAX = 1024 ** 4;

const SHM_UNIT: Record<string, number> = {
	"": 1,
	k: 1024,
	m: 1024 ** 2,
	g: 1024 ** 3,
	t: 1024 ** 4,
};

// Docker's RAM units: 256m is mebibytes, an optional b/ib suffix, bare
// numbers are bytes (legacy exports store the byte count).
const RAM_PATTERN = /^(\d+(?:\.\d+)?)\s*([kmgt])?(?:i?b)?$/i;

const parseRamBytes = (value: string): number | null => {
	const match = RAM_PATTERN.exec(value.trim());
	if (!match) return null;
	const amount = Number(match[1]);
	const unit = (match[2] ?? "").toLowerCase();
	const bytes = amount * (SHM_UNIT[unit] ?? Number.NaN);
	if (!Number.isFinite(bytes) || bytes <= 0 || !Number.isSafeInteger(bytes)) {
		return null;
	}
	return bytes;
};

export const parseShmSize = (value: string): number => {
	const bytes = parseRamBytes(value);
	if (bytes === null) throw new Error(SHM_MESSAGE);
	if (bytes < SHM_MIN || bytes > SHM_MAX) throw new Error(SHM_RANGE);
	return bytes;
};

export const shmSizeError = (value: string): string | null => {
	try {
		parseShmSize(value);
		return null;
	} catch (error) {
		return error instanceof Error ? error.message : SHM_MESSAGE;
	}
};

const DRIVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const hasControlCharacter = (value: string) => {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code <= 31 || code === 127) return true;
	}
	return false;
};

// Drivers and options that stay inside the container's own log files.
// Anything else (syslog, splunk, journald, cloud logging) can reach the host
// network or the host's credentials, so only the instance administrator may
// set it, and only on the panel's own organization.
export const SAFE_LOG_DRIVER_NAMES = ["json-file", "local", "none"] as const;

const SAFE_LOG_DRIVERS: ReadonlySet<string> = new Set(SAFE_LOG_DRIVER_NAMES);

const SAFE_LOG_OPTIONS: ReadonlySet<string> = new Set([
	"max-size",
	"max-file",
	"compress",
	"mode",
	"max-buffer-size",
]);

// The non-blocking mode's ring buffer lives in the Docker daemon's memory on
// the host, one per container, so an untrusted size is capped.
const MAX_BUFFER_SIZE_LIMIT = 64 * 1024 ** 2;

type TrustIssue = { problem: string; message: string };

const logOptionTrustIssue = (option: {
	key: string;
	value: string;
}): TrustIssue | null => {
	const key = option.key.trim();
	if (!key) return null;
	if (!SAFE_LOG_OPTIONS.has(key)) {
		return {
			problem: `log driver option ${key}`,
			message: `Log driver option ${key} is not available`,
		};
	}
	if (key === "max-buffer-size") {
		const bytes = parseRamBytes(option.value);
		if (bytes === null || bytes > MAX_BUFFER_SIZE_LIMIT) {
			return {
				problem: "log driver option max-buffer-size above 64m",
				message: "Log driver option max-buffer-size must be at most 64m",
			};
		}
	}
	return null;
};

const logDriverTrustIssues = (
	driver: LogDriverSetting | null | undefined,
): TrustIssue[] => {
	const name = driver?.Name?.trim() ?? "";
	if (!name) return [];
	const issues: TrustIssue[] = [];
	if (!SAFE_LOG_DRIVERS.has(name)) {
		issues.push({
			problem: `log driver ${name}`,
			message: "Log driver must be json-file, local, or none",
		});
	}
	for (const option of driver?.Options ?? []) {
		const issue = logOptionTrustIssue(option);
		if (issue) issues.push(issue);
	}
	return issues;
};

export const logDriverTrustProblems = (
	driver: LogDriverSetting | null | undefined,
): string[] => logDriverTrustIssues(driver).map((issue) => issue.problem);

export const logDriverTrustError = (
	driver: LogDriverSetting | null | undefined,
): string | null => logDriverTrustIssues(driver)[0]?.message ?? null;

export const logOptionTrustError = (option: {
	key: string;
	value: string;
}): string | null => logOptionTrustIssue(option)?.message ?? null;

export type LogDriverSetting = {
	Name?: string;
	Options?: { key: string; value: string }[];
};

// One option row with a key or a value in it.
export const logOptionError = (option: {
	key: string;
	value: string;
}): string | null => {
	if (hasControlCharacter(option.key)) {
		return "Log driver option names cannot contain control characters";
	}
	if (hasControlCharacter(option.value)) {
		return "Log driver option values cannot contain control characters";
	}
	if (!DRIVER_NAME.test(option.key.trim())) {
		return "Log driver option names must look like max-size";
	}
	if (!option.value.trim()) return "Log driver options need a value";
	return null;
};

export const logDriverError = (
	driver: LogDriverSetting | null | undefined,
): string | null => {
	if (!driver) return null;
	if (hasControlCharacter(driver.Name ?? "")) {
		return "Log driver name cannot contain control characters";
	}
	for (const option of driver.Options ?? []) {
		if (hasControlCharacter(option.key)) {
			return "Log driver option names cannot contain control characters";
		}
		if (hasControlCharacter(option.value)) {
			return "Log driver option values cannot contain control characters";
		}
	}
	const name = driver.Name?.trim() ?? "";
	const options = (driver.Options ?? []).filter(
		(option) => option.key.trim() || option.value.trim(),
	);
	if (!name) {
		return options.length ? "Choose a log driver before setting options" : null;
	}
	if (!DRIVER_NAME.test(name)) {
		return "Log driver name must look like json-file or local";
	}
	const seen = new Set<string>();
	for (const option of options) {
		const problem = logOptionError(option);
		if (problem) return problem;
		const key = option.key.trim();
		if (seen.has(key)) return `Log driver option ${key} is set twice`;
		seen.add(key);
	}
	return null;
};

export type SwarmHealthCheck = {
	Test?: string[];
	Interval?: number;
	Timeout?: number;
	StartPeriod?: number;
	Retries?: number;
};

const HEALTH_CHECK_INSTRUCTIONS = new Set(["CMD", "CMD-SHELL", "NONE"]);

const invalidJsonArrayError = () =>
	new Error("Health check Test must be a JSON array of strings");

// A blank Test is left unset. ["NONE"] would disable the image's own check.
export const normalizeSwarmHealthCheckTest = (
	test: string[] | undefined,
): string[] | undefined => {
	if (!test || test.length === 0) return undefined;

	if (test.every((command) => command.trim() === "")) return undefined;

	// The form's "Add command" leaves blank rows behind.
	const lastFilled = test.findLastIndex((command) => command.trim() !== "");
	if (lastFilled < test.length - 1) {
		return normalizeSwarmHealthCheckTest(test.slice(0, lastFilled + 1));
	}

	if (test.length === 1) {
		const value = test[0]?.trim() ?? "";
		if (!value) return undefined;

		// `CMD-SHELL curl -f …` pasted as one field is the instruction plus
		// the command. `CMD curl -f …` is the same kind of paste: keeping CMD
		// would exec a binary whose name is the whole rest of the line.
		const prefixed = /^(CMD-SHELL|CMD)\s+(\S[\s\S]*)$/i.exec(value);
		if (prefixed) {
			return ["CMD-SHELL", prefixed[2]?.trim() ?? ""];
		}

		if (value.startsWith("[")) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(value);
			} catch {
				// `[ "$A" = 1 ]` and `[[ -f /x ]]` are shell. A broken JSON
				// health array names CMD, CMD-SHELL or NONE, or ends with `"]`.
				if (
					/^\[\s*"(?:CMD-SHELL|CMD|NONE)"/i.test(value) ||
					/"\]\s*$/.test(value)
				) {
					throw invalidJsonArrayError();
				}
				return ["CMD-SHELL", value];
			}
			if (
				!Array.isArray(parsed) ||
				parsed.some((command) => typeof command !== "string")
			) {
				throw invalidJsonArrayError();
			}
			return normalizeSwarmHealthCheckTest(parsed);
		}

		const instruction = value.toUpperCase();
		if (instruction === "NONE") return ["NONE"];
		if (instruction === "CMD" || instruction === "CMD-SHELL") {
			throw new Error(`${instruction} health checks require a command`);
		}
		return ["CMD-SHELL", value];
	}

	const instruction = test[0]?.trim().toUpperCase() ?? "";
	if (!HEALTH_CHECK_INSTRUCTIONS.has(instruction)) {
		throw new Error(
			"Health check Test must begin with CMD, CMD-SHELL, or NONE",
		);
	}
	const rest = test.slice(1).filter((command) => command.trim().length > 0);
	if (instruction === "NONE") {
		if (rest.length > 0) {
			throw new Error(
				"NONE cannot be combined with another health check command",
			);
		}
		return ["NONE"];
	}
	if (rest.length === 0) {
		throw new Error(`${instruction} health checks require a command`);
	}
	// Docker runs `sh -c Test[1]` and hands the later elements to the shell as
	// $0, $1, …, so a command split across rows would lose its arguments.
	if (instruction === "CMD-SHELL") {
		return ["CMD-SHELL", rest.map((command) => command.trim()).join(" ")];
	}
	return ["CMD", ...rest];
};

export const normalizeSwarmHealthCheck = (
	healthCheck: SwarmHealthCheck | null | undefined,
): SwarmHealthCheck | undefined => {
	if (!healthCheck) return undefined;
	const { Test, ...options } = healthCheck;
	const normalizedTest = normalizeSwarmHealthCheckTest(Test);
	const hasOptions = Object.values(options).some(
		(value) => value !== undefined,
	);
	if (!normalizedTest && !hasOptions) return undefined;
	return {
		...options,
		...(normalizedTest ? { Test: normalizedTest } : {}),
	};
};

export type StoredHealthCheckTest =
	| { kind: "unset" }
	| { kind: "current" }
	| { kind: "legacy" }
	| { kind: "invalid"; error: string }
	| { kind: "reshaped"; normalized: string[] };

// Every save path stores a normalized check, so a stored Test that a save
// would not store as it is was saved before 0.1.11:
// - legacy: the first element is not exactly CMD, CMD-SHELL or NONE, so
//   Docker never ran it;
// - invalid: a save now refuses it (["CMD-SHELL", ""] ran `sh -c ""`);
// - reshaped: a save now stores another command (["CMD-SHELL", "curl", "-f",
//   "x"] ran curl with no arguments).
// Changing any of these at deploy would run a command nobody has seen pass
// and Swarm could restart a service that has been fine, so they are sent as
// stored with a warning in the deploy log.
export const classifyStoredHealthCheckTest = (
	test: string[] | undefined,
): StoredHealthCheckTest => {
	if (!test || test.every((command) => command.trim() === "")) {
		return { kind: "unset" };
	}
	if (!HEALTH_CHECK_INSTRUCTIONS.has(test[0] ?? "")) return { kind: "legacy" };
	let normalized: string[] | undefined;
	try {
		normalized = normalizeSwarmHealthCheckTest(test);
	} catch (error) {
		return {
			kind: "invalid",
			error: error instanceof Error ? error.message : "Invalid health check",
		};
	}
	if (!normalized) return { kind: "unset" };
	const lastFilled = test.findLastIndex((command) => command.trim() !== "");
	const filled = test.slice(0, lastFilled + 1);
	return JSON.stringify(normalized) === JSON.stringify(filled)
		? { kind: "current" }
		: { kind: "reshaped", normalized };
};

const sentAsStored = (stored: StoredHealthCheckTest) =>
	stored.kind === "legacy" ||
	stored.kind === "invalid" ||
	stored.kind === "reshaped";

export const healthCheckSentAsStored = (
	health: SwarmHealthCheck | null | undefined,
): boolean => sentAsStored(classifyStoredHealthCheckTest(health?.Test));

export const storedHealthCheckWarning = (
	health: SwarmHealthCheck | null | undefined,
): string | null => {
	const test = health?.Test;
	const stored = classifyStoredHealthCheckTest(test);
	const saved = JSON.stringify(test);
	switch (stored.kind) {
		case "legacy":
			return `Docker does not run this health check: it starts with ${JSON.stringify(test?.[0] ?? "")} instead of CMD, CMD-SHELL, or NONE. It is sent unchanged; edit it in the health check settings to turn it on.`;
		case "invalid":
			return `This health check is sent as saved, ${saved}, but it is not valid now: ${stored.error}. Edit it in the health check settings.`;
		case "reshaped":
			return `This health check is sent as saved, ${saved}. Saving it in the health check settings changes it to ${JSON.stringify(stored.normalized)}.`;
		default:
			return null;
	}
};

export const healthCheckForDeploy = (
	health: SwarmHealthCheck | null | undefined,
): SwarmHealthCheck | undefined => {
	if (!health) return undefined;
	if (healthCheckSentAsStored(health)) return health;
	return normalizeSwarmHealthCheck(health);
};

// No driver name means the daemon default: the field stays off the spec.
export const normalizeLogDriver = (
	driver: LogDriverSetting | null | undefined,
): { Name: string; Options?: Record<string, string> } | undefined => {
	const problem = logDriverError(driver);
	if (problem) throw new Error(problem);
	const name = driver?.Name?.trim() ?? "";
	if (!name) return undefined;
	const options = Object.fromEntries(
		(driver?.Options ?? [])
			.filter((option) => option.key.trim() && option.value.trim())
			.map((option) => [option.key.trim(), option.value.trim()]),
	);
	return {
		Name: name,
		...(Object.keys(options).length > 0 ? { Options: options } : {}),
	};
};

const logDriverKey = (driver: LogDriverSetting | null | undefined): string => {
	const normalized = normalizeLogDriver(driver);
	if (!normalized) return "";
	const options = Object.entries(normalized.Options ?? {}).sort(([a], [b]) =>
		a.localeCompare(b),
	);
	return JSON.stringify([normalized.Name, options]);
};

// Option order and blank option rows do not make a driver a different one.
export const sameLogDriver = (
	left: LogDriverSetting | null | undefined,
	right: LogDriverSetting | null | undefined,
): boolean => {
	try {
		return logDriverKey(left) === logDriverKey(right);
	} catch {
		return false;
	}
};

const healthKey = (health: SwarmHealthCheck | null | undefined): string => {
	if (!health) return "";
	return JSON.stringify({
		Test: health.Test ?? null,
		Interval: health.Interval ?? null,
		Timeout: health.Timeout ?? null,
		StartPeriod: health.StartPeriod ?? null,
		Retries: health.Retries ?? null,
	});
};

export const sameHealthCheck = (
	left: SwarmHealthCheck | null | undefined,
	right: SwarmHealthCheck | null | undefined,
): boolean => healthKey(left) === healthKey(right);
