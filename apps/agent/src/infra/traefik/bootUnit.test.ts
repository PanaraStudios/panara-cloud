import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type Dockerode from "dockerode";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Host } from "../../host/types";
import { setupScript } from "../setup";
import {
	ensureTraefikBootUnit,
	hostNamespaceOptions,
	removeHostSetups,
	runInHostNamespaces,
	TRAEFIK_BOOT_UNIT_FILE,
	traefikBootSetup,
	traefikBootSetupOrWarn,
	traefikBootUpdate,
} from "./bootUnit";

const installSh = readFileSync(
	new URL("../../../../../deploy/install.sh", import.meta.url),
	"utf8",
);

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "panara-cloud-traefik-boot-"));
	mkdirSync(join(dir, "bin"));
	mkdirSync(join(dir, "units"));
	mkdirSync(join(dir, "run-systemd"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Commands the scripts call, as stubs that log their arguments.
const stub = (name: string, body = "exit 0") =>
	writeFileSync(
		join(dir, "bin", name),
		`#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\n${body}\n`,
		{ mode: 0o755 },
	);

const run = (script: string) => {
	const result = spawnSync("sh", ["-c", script], {
		encoding: "utf8",
		env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin` },
	});
	let calls: string[] = [];
	try {
		calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
	} catch {}
	rmSync(join(dir, "calls"), { force: true });
	return { ...result, calls };
};

const local = (script: string) =>
	script
		.replaceAll("/etc/systemd/system/", `${dir}/units/`)
		.replaceAll("/run/systemd/system", `${dir}/run-systemd`);

describe("the Traefik boot unit", () => {
	test("install.sh carries the same setup block, for install and upgrade", () => {
		const block = installSh.match(
			/# BEGIN generated traefik boot\n([\s\S]*?)\t# END generated traefik boot/,
		)?.[1];
		expect(block).toBe(traefikBootSetup());
		expect(
			installSh.match(/\tpanel_setup\n\tensure_traefik_boot\n/g),
		).toHaveLength(2);
	});

	test("deploy servers get it in their setup, build servers don't", () => {
		expect(setupScript({ serverType: "deploy" })).toContain(
			traefikBootSetupOrWarn(),
		);
		expect(setupScript({ serverType: "build" })).not.toContain(
			"panara-cloud-traefik.service",
		);
	});

	test("waits for Docker and runs again when Docker restarts", () => {
		expect(TRAEFIK_BOOT_UNIT_FILE).toContain("After=docker.service");
		expect(TRAEFIK_BOOT_UNIT_FILE).toContain("PartOf=docker.service");
		expect(TRAEFIK_BOOT_UNIT_FILE).toContain("RemainAfterExit=yes");
		expect(TRAEFIK_BOOT_UNIT_FILE).toContain("WantedBy=multi-user.target");
	});

	test("installing again changes nothing; a new unit is reloaded", () => {
		stub("systemctl");
		const script = `SUDO_CMD=""\n${local(traefikBootSetup())}`;
		const unit = join(dir, "units", "panara-cloud-traefik.service");

		const first = run(script);
		expect(first.status).toBe(0);
		expect(readFileSync(unit, "utf8")).toBe(TRAEFIK_BOOT_UNIT_FILE);
		expect(first.calls).toEqual([
			"systemctl daemon-reload",
			"systemctl enable panara-cloud-traefik.service",
		]);

		const second = run(script);
		expect(second.calls).toEqual([
			"systemctl enable panara-cloud-traefik.service",
		]);
		expect(spawnSync("ls", [join(dir, "units")]).stdout.toString()).toBe(
			"panara-cloud-traefik.service\n",
		);

		writeFileSync(unit, "[Unit]\nDescription=older\n");
		const third = run(script);
		expect(third.calls[0]).toBe("systemctl daemon-reload");
		expect(readFileSync(unit, "utf8")).toBe(TRAEFIK_BOOT_UNIT_FILE);
	});

	// Root writes through the folder's permissions.
	test.skipIf(process.getuid?.() === 0)(
		"an unwritable unit folder is a failure, not a ✅",
		() => {
			stub("systemctl");
			chmodSync(join(dir, "units"), 0o555);
			try {
				const result = run(`SUDO_CMD=""\n${local(traefikBootSetup())}`);
				expect(result.status).toBe(1);
				expect(result.stderr).toContain(
					"❌ The Traefik boot unit was not installed: writing",
				);
				expect(result.stdout).not.toContain("✅");
				expect(result.calls).toEqual([]);
			} finally {
				chmodSync(join(dir, "units"), 0o755);
			}
		},
	);

	test.each([
		["daemon-reload", '[ "$1" != daemon-reload ]', "systemctl daemon-reload"],
		[
			"enable",
			'[ "$1" != enable ]',
			"systemctl enable panara-cloud-traefik.service",
		],
	])("a failing %s is a failure", (_label, body, step) => {
		stub("systemctl", body);
		const result = run(`SUDO_CMD=""\n${local(traefikBootSetup())}`);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(`not installed: ${step} failed`);
		expect(readdirSync(join(dir, "units"))).not.toContain(
			"panara-cloud-traefik.service.new",
		);
	});

	test("a setup goes on with a warning; the per-server update reports the failure", () => {
		stub("systemctl", '[ "$1" != enable ]');
		const setup = run(
			`set -e\nSUDO_CMD=""\n${local(traefikBootSetupOrWarn())}\necho "setup went on"`,
		);
		expect(setup.status).toBe(0);
		expect(setup.stdout).toContain("⚠️ Traefik may not start by itself");
		expect(setup.stdout).toContain("setup went on");

		stub("id", "echo 0");
		stub("docker", "exit 0");
		const update = run(local(traefikBootUpdate()));
		expect(update.status).toBe(1);
	});

	test("without systemd nothing is written", () => {
		stub("systemctl");
		rmSync(join(dir, "run-systemd"), { recursive: true });
		const result = run(`SUDO_CMD=""\n${local(traefikBootSetup())}`);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("No systemd");
		expect(result.calls).toEqual([]);
	});

	test("existing servers: skipped (exit 3, for a later try) without root, Docker or Traefik", () => {
		stub("systemctl");
		stub("id", "echo 1000");
		stub("sudo", "exit 1");
		const noRoot = run(local(traefikBootUpdate()));
		expect(noRoot.status).toBe(3);
		expect(noRoot.stdout.trim()).toBe(
			"skipped: no root access (root or passwordless sudo)",
		);

		stub("id", "echo 0");
		stub("docker", "exit 1");
		const noDocker = run(local(traefikBootUpdate()));
		expect(noDocker.status).toBe(3);
		expect(noDocker.stdout.trim()).toBe("skipped: Docker is not running");

		stub("docker", '[ "$1" = info ]');
		const noTraefik = run(local(traefikBootUpdate()));
		expect(noTraefik.status).toBe(3);
		expect(noTraefik.stdout.trim()).toBe(
			"skipped: no panara-cloud-traefik container yet",
		);
		expect(noTraefik.calls).not.toContain("systemctl daemon-reload");

		stub("docker", "exit 0");
		const installed = run(local(traefikBootUpdate()));
		expect(installed.status).toBe(0);
		expect(installed.calls).toContain("systemctl daemon-reload");
	});

	test("the update on a server has a deadline of its own", async () => {
		let signal: AbortSignal | undefined;
		const host = {
			kind: "ssh",
			exec: async (_command: string, options?: { signal?: AbortSignal }) => {
				signal = options?.signal;
				return { code: 0, output: "" };
			},
		} as unknown as Host;
		await ensureTraefikBootUnit(host);
		expect(signal).toBeInstanceOf(AbortSignal);
		expect(signal?.aborted).toBe(false);
	});

	test('a server answering "skipped" is reported as not installed; a failure throws', async () => {
		const sshHost = (code: number, output: string) =>
			({
				kind: "ssh",
				exec: async () => ({ code, output }),
			}) as unknown as Host;
		await expect(
			ensureTraefikBootUnit(sshHost(3, "skipped: Docker is not running\n")),
		).resolves.toEqual({
			installed: false,
			output: "skipped: Docker is not running",
		});
		await expect(
			ensureTraefikBootUnit(sshHost(0, "Traefik starts at boot ✅\n")),
		).resolves.toEqual({
			installed: true,
			output: "Traefik starts at boot ✅",
		});
		await expect(
			ensureTraefikBootUnit(sshHost(1, "tee: Read-only file system")),
		).rejects.toThrow("tee: Read-only file system");
	});
});

// The unit's ExecStart, as /bin/sh runs it once systemd has turned `$$`
// into `$`.
const execStart = () => {
	const line = TRAEFIK_BOOT_UNIT_FILE.split("\n").find((l) =>
		l.startsWith("ExecStart=/bin/sh -c '"),
	);
	return (line ?? "")
		.slice("ExecStart=/bin/sh -c '".length, -1)
		.replaceAll("$$", "$");
};

describe("the unit's start loop", () => {
	test("starts Traefik once the network is back", () => {
		stub("sleep");
		writeFileSync(join(dir, "tries"), "");
		stub(
			"docker",
			`case "$1 $2" in
"network inspect") echo x >> "${dir}/tries"; [ "$(wc -l < "${dir}/tries")" -ge 3 ] ;;
*) exit 0 ;;
esac`,
		);
		const result = run(execStart());
		expect(result.status).toBe(0);
		expect(result.calls.filter((c) => c === "sleep 2")).toHaveLength(2);
		expect(result.calls.at(-1)).toBe("docker start panara-cloud-traefik");
	});

	test("does nothing without a Traefik container", () => {
		stub("docker", '[ "$1" != container ]');
		const result = run(execStart());
		expect(result.status).toBe(0);
		expect(result.calls).toEqual([
			"docker container inspect panara-cloud-traefik",
		]);
	});

	test("gives up after three minutes and says why", () => {
		stub("sleep");
		stub("docker", '[ "$1" = container ]');
		const result = run(execStart());
		expect(result.status).toBe(1);
		expect(result.calls.filter((c) => c === "sleep 2")).toHaveLength(90);
		expect(result.stderr).toContain(
			"panara-cloud-traefik did not start: panara-cloud-network is missing",
		);
	});
});

describe("the panel host's short-lived setup container", () => {
	test("runs in the host's namespaces and removes itself", () => {
		const options = hostNamespaceOptions("agent@sha256:1", "echo hi");
		expect(options.Entrypoint).toEqual(["nsenter"]);
		expect(options.Cmd?.slice(0, 2)).toEqual(["--target=1", "--mount"]);
		expect(options.Cmd?.slice(-3)).toEqual(["sh", "-c", "echo hi"]);
		expect(options.HostConfig).toMatchObject({
			AutoRemove: true,
			Privileged: true,
			PidMode: "host",
		});
		expect(options.Labels).toMatchObject({
			"panara-cloud.role": "host-setup",
		});
	});

	// A container whose exit comes when `exit` is called (never, if not).
	// A container whose exit comes when `exit` is called; `override` swaps in
	// misbehaving steps.
	const fakeDocker = (
		output: string,
		override: {
			create?: () => Promise<unknown>;
			start?: () => Promise<void>;
			wait?: () => Promise<{ StatusCode: number }>;
			remove?: () => Promise<void>;
			list?: () => Promise<{ Id: string }[]>;
		} = {},
	) => {
		const removed: string[] = [];
		let exit: (value: { StatusCode: number }) => void = () => {};
		const stream = new PassThrough();
		const container = {
			wait:
				override.wait ??
				(() =>
					new Promise<{ StatusCode: number }>((resolve) => {
						exit = resolve;
					})),
			attach: async () => stream,
			start:
				override.start ??
				(async () => {
					stream.write(output);
				}),
			id: "c0ffee",
			remove:
				override.remove ??
				(async () => {
					removed.push("created");
				}),
		};
		const docker = {
			createContainer: override.create
				? async () => {
						await override.create?.();
						return container;
					}
				: async () => container,
			listContainers:
				override.list ??
				(async (options: { filters: { label: string[] } }) =>
					options.filters.label[0] === "panara-cloud.role=host-setup"
						? [{ Id: "left-1" }, { Id: "left-2" }]
						: []),
			getContainer: (id: string) => ({
				remove:
					override.remove ??
					(async () => {
						removed.push(id);
					}),
			}),
		} as unknown as Dockerode;
		return {
			docker,
			removed,
			exit: (code: number) => exit({ StatusCode: code }),
		};
	};

	// Collects unhandled rejections while `run` and a little after it go on.
	const unhandledDuring = async (run: () => Promise<unknown>) => {
		const seen: unknown[] = [];
		const listener = (reason: unknown) => seen.push(reason);
		process.on("unhandledRejection", listener);
		try {
			await run().catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, 100));
		} finally {
			process.off("unhandledRejection", listener);
		}
		return seen;
	};

	test("a start that never returns ends at the deadline, removed, with nothing unhandled", async () => {
		const fake = fakeDocker("", { start: () => new Promise(() => {}) });
		let error: unknown;
		const seen = await unhandledDuring(async () => {
			error = await runInHostNamespaces(fake.docker, "agent", "x", 30).catch(
				(e: unknown) => e,
			);
		});
		expect(String(error)).toContain("did not finish within 0.03s");
		expect(fake.removed).toEqual(["created"]);
		expect(seen).toEqual([]);
	});

	test("a wait that fails, or a start that throws, is the error; nothing unhandled", async () => {
		const waitFails = fakeDocker("", {
			wait: () => Promise.reject(new Error("wait: connection reset")),
		});
		const startFails = fakeDocker("", {
			start: () => Promise.reject(new Error("start: no such image")),
		});
		const errors: string[] = [];
		const seen = await unhandledDuring(async () => {
			for (const fake of [waitFails, startFails]) {
				errors.push(
					String(
						await runInHostNamespaces(fake.docker, "agent", "x", 1_000).catch(
							(e: unknown) => e,
						),
					),
				);
			}
		});
		expect(errors).toEqual([
			"Error: wait: connection reset",
			"Error: start: no such image",
		]);
		expect(waitFails.removed).toEqual(["created"]);
		expect(startFails.removed).toEqual(["created"]);
		expect(seen).toEqual([]);
	});

	test("a removal Docker never answers doesn't hold the setup; it is said", async () => {
		const never = () => new Promise<void>(() => {});
		const fake = fakeDocker("done", { remove: never });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			let result: unknown;
			const seen = await unhandledDuring(async () => {
				const running = runInHostNamespaces(
					fake.docker,
					"agent",
					"x",
					1_000,
					30,
				);
				await new Promise((resolve) => setTimeout(resolve, 10));
				fake.exit(0);
				result = await running;
			});
			expect(result).toEqual({ code: 0, output: "done" });
			expect(warn).toHaveBeenCalledWith(
				"Host setup container c0ffee not removed (Docker did not remove it within 0.03s); the next run removes it",
			);
			expect(seen).toEqual([]);

			const silent = fakeDocker("", { list: () => new Promise(() => {}) });
			const started = Date.now();
			await removeHostSetups(silent.docker, 30);
			expect(Date.now() - started).toBeLessThan(1_000);
			const stuck = fakeDocker("", { remove: never });
			await removeHostSetups(stuck.docker, 30);
			expect(warn).toHaveBeenCalledTimes(3);
		} finally {
			warn.mockRestore();
		}
	});

	test("a container created after the deadline is removed too", async () => {
		const fake = fakeDocker("", {
			create: () => new Promise((resolve) => setTimeout(resolve, 60)),
		});
		const seen = await unhandledDuring(() =>
			runInHostNamespaces(fake.docker, "agent", "x", 20),
		);
		expect(fake.removed).toEqual(["created"]);
		expect(seen).toEqual([]);
	});

	test("returns its exit status and output", async () => {
		const fake = fakeDocker("Traefik starts at boot ✅\r\n");
		const running = runInHostNamespaces(fake.docker, "agent", "script");
		await new Promise((resolve) => setTimeout(resolve, 10));
		fake.exit(0);
		await expect(running).resolves.toEqual({
			code: 0,
			output: "Traefik starts at boot ✅",
		});
		// Already gone by AutoRemove; removing again is harmless.
		expect(fake.removed).toEqual(["created"]);
	});

	test("one that hangs is removed after the timeout", async () => {
		const fake = fakeDocker("");
		await expect(
			runInHostNamespaces(fake.docker, "agent", "sleep 999", 50),
		).rejects.toThrow("did not finish within 0.05s and was removed");
		expect(fake.removed).toEqual(["created"]);
	});

	test("ones left by an agent that stopped are removed", async () => {
		const fake = fakeDocker("");
		await removeHostSetups(fake.docker);
		expect(fake.removed).toEqual(["left-1", "left-2"]);
	});
});
