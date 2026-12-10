import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LocalHost } from "../host/local";
import type { ExecOptions, ExecResult, Host } from "../host/types";
import { deployScripts, layoutOf } from "./host";
import {
	isJobConfigDir,
	jobDockerConfig,
	KEEP_ALIVE_MS,
	sweepDockerConfigs,
	sweepScript,
	useDockerConfig,
	withRegistryLogins,
} from "./registries";

const registries = [
	{ registryUrl: "", username: "hub-user", password: "hub-pass" },
	{ registryUrl: "ghcr.io", username: "gh-user", password: "gh-pass" },
];

// Answers the config folder script, fails logins to Docker Hub, and records
// every command (the sweep and the folder's removal included).
const fakeHost = (
	options: {
		rm?: ExecResult;
		abortOnLogin?: AbortController;
		dir?: string;
		config?: string;
	} = {},
) => {
	const calls: { command: string; input?: string }[] = [];
	const written: Record<string, string> = {};
	const host = {
		run: async (command: string) => {
			if (command.includes("mktemp")) {
				calls.push({ command: "<create config>" });
				return `${options.dir ?? "/tmp/panara-cloud-docker-abcd1234"}\n`;
			}
			calls.push({ command: "<read config>" });
			return options.config ?? "";
		},
		writeFile: async (path: string, content: string) => {
			calls.push({ command: `<write ${path}>` });
			written[path] = content;
		},
		exec: async (
			command: string,
			execOptions?: ExecOptions,
		): Promise<ExecResult> => {
			calls.push({ command, input: execOptions?.input });
			if (command.startsWith("rm -rf"))
				return options.rm ?? { code: 0, output: "" };
			if (!command.includes(" login ")) return { code: 0, output: "" };
			if (options.abortOnLogin) {
				options.abortOnLogin.abort();
				return { code: 1, output: "killed" };
			}
			return command.includes("ghcr.io")
				? { code: 0, output: "Login Succeeded" }
				: {
						code: 1,
						output:
							"Error response from daemon: unauthorized: incorrect username or password hub-pass",
					};
		},
	} as unknown as Host;
	return {
		host,
		calls,
		written,
		commands: () => calls.map((call) => call.command),
	};
};

const quiet = { line: () => {} };

describe("the job's docker config", () => {
	test("drops the server's credential helpers so logins stay in the job's folder", () => {
		expect(
			JSON.parse(
				jobDockerConfig(
					JSON.stringify({
						auths: { "ghcr.io": { auth: "Zzpw" }, "quay.io": {} },
						credsStore: "secretservice",
						credHelpers: { "123.dkr.ecr.eu-west-1.amazonaws.com": "ecr-login" },
						proxies: { default: { httpProxy: "http://proxy:3128" } },
					}),
				),
			),
		).toEqual({
			auths: { "ghcr.io": { auth: "Zzpw" }, "quay.io": {} },
			proxies: { default: { httpProxy: "http://proxy:3128" } },
		});
	});

	test.each([
		["no config", ""],
		["an empty one", "{}"],
		["one with no logins", '{"auths":{},"credsStore":""}'],
		["an unreadable one", "{not json"],
	])(
		"%s still has an auths entry, so docker looks for no helper",
		(_label, source) => {
			expect(JSON.parse(jobDockerConfig(source))).toEqual({
				auths: { "panara-cloud.invalid": {} },
			});
		},
	);
});

describe("the job's docker config, keys in any case", () => {
	test("drops credsStore and credHelpers whatever their case, and merges every auths", () => {
		expect(
			JSON.parse(
				jobDockerConfig(
					JSON.stringify({
						CredsStore: "osxkeychain",
						CREDHELPERS: { "gcr.io": "gcloud" },
						credsstore: "pass",
						Auths: { "ghcr.io": { auth: "Zzpw" } },
						AUTHS: { "quay.io": {} },
						auths: { "own.example": { auth: "b3du" } },
						DetachKeys: "ctrl-x",
					}),
				),
			),
		).toEqual({
			auths: {
				"ghcr.io": { auth: "Zzpw" },
				"quay.io": {},
				"own.example": { auth: "b3du" },
			},
			DetachKeys: "ctrl-x",
		});
	});

	test("case variants of an empty auths still get the marker", () => {
		expect(
			JSON.parse(jobDockerConfig('{"Auths":{},"CredsStore":"x"}')),
		).toEqual({ auths: { "panara-cloud.invalid": {} } });
	});
});

describe("handing the folder over", () => {
	test("only what mktemp makes is accepted as the folder", () => {
		for (const dir of [
			"/tmp/panara-cloud-docker-abcd1234",
			"/home/u/tmp/panara-cloud-docker-Zx9KmQ2a",
		]) {
			expect(isJobConfigDir(dir)).toBe(true);
		}
		for (const dir of [
			"[123 characters of earlier output omitted]",
			"tmp/panara-cloud-docker-abcd1234",
			"/",
			"/tmp",
			"/tmp/panara-cloud-docker-",
			"/tmp/../etc/panara-cloud-docker-abcd1234",
			"/tmp/panara-cloud-docker-abcd1234/..",
			"/tmp/panara-cloud-docker-abcd1234\n/etc",
		]) {
			expect(isJobConfigDir(dir)).toBe(false);
		}
	});

	test("a folder that isn't one is refused before anything is written or removed", async () => {
		const { host, commands } = fakeHost({
			dir: "[6815744 characters of earlier output omitted]",
		});
		await expect(
			withRegistryLogins(host, registries, quiet, undefined, async () => {}),
		).rejects.toThrow("Could not create a folder for the registry logins");
		expect(commands()).toEqual([sweepScript, "<create config>"]);
	});

	test("a config over 1 MiB is left out, said in the log", async () => {
		const { host, written } = fakeHost({ config: "TOO_BIG" });
		const lines: string[] = [];
		await withRegistryLogins(
			host,
			registries.slice(1),
			{ line: (line: string) => lines.push(line) },
			undefined,
			async () => {},
		);
		expect(lines[0]).toBe(
			"⚠️ The server's docker config is over 1 MiB; this job logs in without the registry logins kept in it",
		);
		expect(
			JSON.parse(
				written["/tmp/panara-cloud-docker-abcd1234/config.json"] ?? "",
			),
		).toEqual({ auths: { "panara-cloud.invalid": {} } });
	});
});

describe("compose registry logins", () => {
	test("no saved registries: only the sweep runs and the user's config is used", async () => {
		const { host, commands } = fakeHost();
		await expect(
			withRegistryLogins(host, [], quiet, undefined, async (dir) => dir),
		).resolves.toBeNull();
		expect(commands()).toEqual([sweepScript]);
		expect(useDockerConfig(null)).toEqual([]);
	});

	test("logs in to every registry in the job's config; a failed one is reported, not fatal", async () => {
		const { host, calls, commands } = fakeHost();
		const lines: string[] = [];
		const seen = await withRegistryLogins(
			host,
			registries,
			{ line: (line: string) => lines.push(line) },
			undefined,
			async (dir) => {
				expect(commands().at(-1)).toContain("login ghcr.io");
				return dir;
			},
		);
		expect(seen).toBe("/tmp/panara-cloud-docker-abcd1234");
		expect(calls.slice(4, 6)).toEqual([
			{
				command:
					"docker --config /tmp/panara-cloud-docker-abcd1234 login --username hub-user --password-stdin",
				input: "hub-pass",
			},
			{
				command:
					"docker --config /tmp/panara-cloud-docker-abcd1234 login ghcr.io --username gh-user --password-stdin",
				input: "gh-pass",
			},
		]);
		expect(commands().at(-1)).toBe("rm -rf /tmp/panara-cloud-docker-abcd1234");
		expect(lines).toEqual([
			"Logging in to Docker Hub as hub-user",
			"⚠️ Login to Docker Hub failed: Error response from daemon: unauthorized: incorrect username or password ***",
			"Logging in to ghcr.io as gh-user",
		]);
		expect(commands().join("\n")).not.toContain("hub-pass");
		expect(commands().join("\n")).not.toContain("gh-pass");
	});

	test("a cancel during a login stops the job and still removes the folder", async () => {
		const controller = new AbortController();
		const { host, commands } = fakeHost({ abortOnLogin: controller });
		let ran = false;
		await expect(
			withRegistryLogins(
				host,
				registries,
				quiet,
				controller.signal,
				async () => {
					ran = true;
				},
			),
		).rejects.toThrow("killed");
		expect(ran).toBe(false);
		expect(commands().at(-1)).toBe("rm -rf /tmp/panara-cloud-docker-abcd1234");
	});

	test("a failing job still removes the folder; a failed removal is said", async () => {
		const { host, commands } = fakeHost({
			rm: { code: 1, output: "rm: cannot remove: Read-only file system" },
		});
		const lines: string[] = [];
		await expect(
			withRegistryLogins(
				host,
				registries.slice(1),
				{ line: (line: string) => lines.push(line) },
				undefined,
				async () => {
					throw new Error("compose up failed");
				},
			),
		).rejects.toThrow("compose up failed");
		expect(commands().at(-1)).toBe("rm -rf /tmp/panara-cloud-docker-abcd1234");
		expect(lines.at(-1)).toBe(
			"⚠️ Could not remove the registry logins folder /tmp/panara-cloud-docker-abcd1234 (rm: cannot remove: Read-only file system); the next compose job on this server removes it once it is an hour old",
		);
	});

	test("both deploy scripts run docker with the job's config", () => {
		const input = {
			compose: {
				id: "c1",
				organizationId: "o",
				projectId: "p",
				environmentId: "e",
				name: "Shop",
				appName: "shop-abc123",
				composeType: "docker-compose" as const,
				sourceType: "raw" as const,
				composePath: "docker-compose.yml",
				command: "",
				createEnvFile: true,
				randomize: false,
				suffix: "",
				isolatedDeployment: false,
				isolatedDeploymentsVolume: false,
				pullImages: true,
			},
			composeFile: null,
			env: "",
			projectEnv: "",
			environmentEnv: "",
			domains: [],
			mounts: [],
			serviceNetworks: [],
		};
		const scripts = deployScripts(input, layoutOf(input), {
			preparation: [{ args: "PULL", mayFail: false }],
			args: "UP",
			freshVolumes: false,
			guard: [],
			dockerConfig: "/tmp/panara-cloud-docker-abcd1234",
		});
		for (const script of [scripts.prepare, scripts.apply]) {
			const lines = script.split("\n");
			const setter = lines.indexOf(
				'DOCKER="$DOCKER --config /tmp/panara-cloud-docker-abcd1234"',
			);
			expect(setter).toBeGreaterThan(
				lines.findIndex((line) => line.startsWith('DOCKER="docker"')),
			);
			expect(lines.findIndex((line) => line.includes("$DOCKER PULL"))).toBe(
				script === scripts.prepare ? lines.length - 1 : -1,
			);
		}
	});
});

describe("the job's docker config folder, in a real shell", () => {
	let home: string;
	const saved = { config: process.env.DOCKER_CONFIG, tmp: process.env.TMPDIR };
	afterEach(() => {
		for (const [key, value] of [
			["DOCKER_CONFIG", saved.config],
			["TMPDIR", saved.tmp],
		] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(home, { recursive: true, force: true });
	});

	const setUp = () => {
		home = mkdtempSync(join(tmpdir(), "panara-cloud-dockercfg-"));
		const source = join(home, ".docker");
		mkdirSync(join(source, "cli-plugins"), { recursive: true });
		mkdirSync(join(home, "tmp"));
		writeFileSync(
			join(source, "config.json"),
			JSON.stringify({
				auths: { "existing.example": { auth: "dTpw" } },
				credsStore: "pass",
				credHelpers: { "gcr.io": "gcloud" },
				detachKeys: "ctrl-x",
			}),
		);
		process.env.DOCKER_CONFIG = source;
		process.env.TMPDIR = join(home, "tmp");
		const local = new LocalHost();
		// Logins answer without Docker; everything else runs in bash.
		const host = {
			...local,
			run: local.run.bind(local),
			writeFile: local.writeFile.bind(local),
			exec: (command: string, options?: ExecOptions) =>
				command.includes(" login ")
					? Promise.resolve({ code: 0, output: "Login Succeeded" })
					: local.exec(command, options),
		} as unknown as Host;
		return { source, host };
	};

	test("copies the user's logins, links plugins, and is removed afterwards", async () => {
		const { source, host } = setUp();
		let created = "";
		await withRegistryLogins(
			host,
			registries,
			quiet,
			undefined,
			async (dir) => {
				created = dir ?? "";
				const config = join(created, "config.json");
				expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
					auths: { "existing.example": { auth: "dTpw" } },
					detachKeys: "ctrl-x",
				});
				expect(statSync(config).mode & 0o777).toBe(0o600);
				expect(lstatSync(join(created, "cli-plugins")).isSymbolicLink()).toBe(
					true,
				);
				expect(existsSync(join(created, "buildx"))).toBe(false);
			},
		);
		expect(created.startsWith(join(home, "tmp", "panara-cloud-docker-"))).toBe(
			true,
		);
		expect(existsSync(created)).toBe(false);
		expect(existsSync(join(source, "cli-plugins"))).toBe(true);
	});

	test("a 6.5 MiB config neither corrupts the folder hand-off nor reaches the job", async () => {
		const { source, host } = setUp();
		writeFileSync(
			join(source, "config.json"),
			JSON.stringify({
				auths: { "existing.example": { auth: "dTpw" } },
				padding: "x".repeat(6.5 * 1024 * 1024),
			}),
		);
		const lines: string[] = [];
		let config = "";
		let created = "";
		await withRegistryLogins(
			host,
			registries,
			{ line: (line: string) => lines.push(line) },
			undefined,
			async (dir) => {
				created = dir ?? "";
				config = readFileSync(join(created, "config.json"), "utf8");
			},
		);
		expect(created.startsWith(join(home, "tmp", "panara-cloud-docker-"))).toBe(
			true,
		);
		expect(JSON.parse(config)).toEqual({
			auths: { "panara-cloud.invalid": {} },
		});
		expect(lines[0]).toContain("over 1 MiB");
		expect(existsSync(created)).toBe(false);
	});

	test("the sweep removes only our folders left for over an hour", async () => {
		const { host } = setUp();
		const tmp = join(home, "tmp");
		for (const name of [
			"panara-cloud-docker-old",
			"panara-cloud-docker-fresh",
			"other-old",
		]) {
			mkdirSync(join(tmp, name));
			writeFileSync(join(tmp, name, "config.json"), "{}");
		}
		const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
		for (const name of ["panara-cloud-docker-old", "other-old"]) {
			utimesSync(join(tmp, name), twoHoursAgo, twoHoursAgo);
		}
		await sweepDockerConfigs(host);
		expect(readdirSync(tmp).sort()).toEqual([
			"other-old",
			"panara-cloud-docker-fresh",
		]);
	});
});

describe("a job's folder in use", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	test("is touched while the job runs, so the sweep never takes it", async () => {
		vi.useFakeTimers();
		const { host, commands } = fakeHost();
		await withRegistryLogins(
			host,
			registries.slice(1),
			quiet,
			undefined,
			async () => {
				vi.advanceTimersByTime(KEEP_ALIVE_MS * 2);
			},
		);
		expect(
			commands().filter(
				(c) => c === "touch -c /tmp/panara-cloud-docker-abcd1234",
			),
		).toHaveLength(2);
		vi.advanceTimersByTime(KEEP_ALIVE_MS * 2);
		expect(commands().filter((c) => c.startsWith("touch"))).toHaveLength(2);
	});
});
