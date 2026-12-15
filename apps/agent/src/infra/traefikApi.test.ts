import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { Host } from "../host/types";
import {
	ACME_PATH,
	acmeAccountEmail,
	DASHBOARD_CONFIG_FILE,
	DASHBOARD_CONFIG_PATH,
	dashboardProtected,
	dashboardRoutingConfig,
	ensureTraefikConfig,
	MAIN_CONFIG_PATH,
	mainTraefikConfig,
	readYaml,
	toYaml,
} from "./traefik/config";
import {
	applyLetsEncryptEmail,
	containerSettings,
	ensureTraefikImage,
} from "./traefik/container";
import { listTraefikFiles, resolveTraefikPath } from "./traefik/files";

const STRIP = "panara-cloud-strip-internal@file";

const memoryHost = (files: Record<string, string>) => {
	const written: string[] = [];
	const modes: Record<string, number | undefined> = {};
	const host = {
		readFile: async (path: string) => files[path] ?? null,
		writeFile: async (path: string, content: string, mode?: number) => {
			files[path] = content;
			modes[path] = mode;
			written.push(path);
		},
		exec: async () => ({ code: 0, output: "" }),
		run: async (command: string) => {
			const removed = /^rm -f '?([^' ]+)'? /.exec(command)?.[1];
			if (!removed) throw new Error(`unexpected command: ${command}`);
			delete files[removed];
			return "";
		},
	};
	return Object.assign(host as unknown as Host, { written, modes });
};

describe("the Let's Encrypt email", () => {
	const setup = (acme?: string) => {
		const files: Record<string, string> = {
			[MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true)),
			...(acme === undefined ? {} : { [ACME_PATH]: acme }),
		};
		const calls: string[] = [];
		const lines: string[] = [];
		const apply = (email: string, exists = true) =>
			applyLetsEncryptEmail(
				memoryHost(files),
				email,
				(line) => lines.push(line),
				{
					exists: async () => exists,
					restart: async () => {
						calls.push("restart");
					},
				},
			);
		const saved = () =>
			(
				parse(files[MAIN_CONFIG_PATH] ?? "") as ReturnType<
					typeof mainTraefikConfig
				>
			).certificatesResolvers?.letsencrypt?.acme?.email;
		return { files, calls, lines, apply, saved };
	};

	test("before Traefik has registered, a new email restarts it once", async () => {
		const { calls, lines, apply, saved } = setup();
		expect(await apply("admin@example.com")).toBe("restarted");
		expect(saved()).toBe("admin@example.com");
		expect(calls).toEqual(["restart"]);
		expect(lines.join("\n")).toContain(
			"Applications do not answer for a few seconds",
		);
		expect(await apply("admin@example.com")).toBe("unchanged");
		expect(calls).toEqual(["restart"]);
	});

	test("an acme.json without an account counts as not registered", async () => {
		for (const acme of [
			"",
			"{}",
			'{"letsencrypt":{"Account":null}}',
			"not json",
		]) {
			const { calls, apply } = setup(acme);
			expect(await apply("admin@example.com")).toBe("restarted");
			expect(calls).toEqual(["restart"]);
		}
		expect(await acmeAccountEmail(memoryHost({}))).toBe(null);
	});

	test("once Traefik is registered, a new email is saved without a restart", async () => {
		const { calls, lines, apply, saved } = setup(
			JSON.stringify({
				letsencrypt: {
					Account: { Email: "first@example.com", Registration: {} },
					Certificates: [],
				},
			}),
		);
		expect(await apply("second@example.com")).toBe("saved");
		expect(saved()).toBe("second@example.com");
		expect(calls).toEqual([]);
		expect(lines).toEqual([
			"Let's Encrypt email saved. Traefik is already registered with Let's Encrypt (as first@example.com) and keeps that account, so it is not restarted",
		]);
	});

	test("no Traefik container, nothing to restart", async () => {
		const { calls, apply, saved } = setup();
		expect(await apply("admin@example.com", false)).toBe("saved");
		expect(saved()).toBe("admin@example.com");
		expect(calls).toEqual([]);
	});
});

describe("Traefik API exposure", () => {
	const USERS = [
		"admin:$2b$10$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234",
	];
	const NEW_USERS = [
		"admin:$2b$10$zyxwvutsrqponmlkjihgfeZYXWVUTSRQPONMLKJIHGFEDCBA98765",
	];
	const mainOf = (files: Record<string, string>) =>
		parse(files[MAIN_CONFIG_PATH] ?? "") as ReturnType<
			typeof mainTraefikConfig
		>;
	const routingOf = (files: Record<string, string>) =>
		parse(files[DASHBOARD_CONFIG_PATH] ?? "null");

	test("no config serves the unauthenticated API", () => {
		const off = mainTraefikConfig(true);
		expect(off.api).toBeUndefined();
		expect(Object.keys(off.entryPoints ?? {})).toEqual(["web", "websecure"]);
		const on = mainTraefikConfig(true, true);
		expect(on.api).toEqual({ dashboard: true });
		expect(on.entryPoints?.traefik).toEqual({
			address: ":8080",
			http: { middlewares: [STRIP] },
		});
	});

	test("the dashboard's router asks for the password on every path of its port", () => {
		expect(dashboardRoutingConfig(USERS)).toEqual({
			http: {
				routers: {
					"panara-cloud-dashboard": {
						rule: "PathPrefix(`/`)",
						service: "api@internal",
						entryPoints: ["traefik"],
						middlewares: ["panara-cloud-dashboard-auth"],
					},
				},
				middlewares: {
					"panara-cloud-dashboard-auth": { basicAuth: { users: USERS } },
				},
			},
		});
	});

	test("switching the dashboard on writes its entry point and its router", async () => {
		const files: Record<string, string> = {
			[MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true)),
		};
		const host = memoryHost(files);
		const result = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: USERS,
		});
		expect(result).toMatchObject({ changedMain: true, dashboard: true });
		expect(mainOf(files).api).toEqual({ dashboard: true });
		expect(mainOf(files).entryPoints?.traefik).toEqual({
			address: ":8080",
			http: { middlewares: [STRIP] },
		});
		expect(routingOf(files)).toEqual(dashboardRoutingConfig(USERS));
		expect(host.modes[DASHBOARD_CONFIG_PATH]).toBe(0o600);
		expect(JSON.stringify(files)).not.toContain("insecure");

		host.written.length = 0;
		const again = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: USERS,
		});
		expect(again).toMatchObject({ changedMain: false, dashboard: true });
		expect(host.written).toEqual([]);
	});

	test("a new password rewrites the router and leaves the main config alone", async () => {
		const files: Record<string, string> = {};
		const host = memoryHost(files);
		await ensureTraefikConfig(host, { swarmWorker: false, dashboard: USERS });
		host.written.length = 0;
		const result = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: NEW_USERS,
		});
		expect(result).toMatchObject({ changedMain: false, dashboard: true });
		expect(host.written).toEqual([DASHBOARD_CONFIG_PATH]);
		expect(routingOf(files)).toEqual(dashboardRoutingConfig(NEW_USERS));
		expect(JSON.stringify(files)).not.toContain(USERS[0]);
	});

	test("existing insecure configs lose the insecure API, dashboard on or off", async () => {
		const legacy = { ...mainTraefikConfig(true), api: { insecure: true } };
		const off = { [MAIN_CONFIG_PATH]: toYaml(legacy) };
		const result = await ensureTraefikConfig(memoryHost(off), {
			swarmWorker: false,
			dashboard: null,
		});
		expect(result).toMatchObject({ changedMain: true, dashboard: false });
		expect(mainOf(off).api).toBeUndefined();
		expect(mainOf(off).entryPoints?.traefik).toBeUndefined();
		expect(off[DASHBOARD_CONFIG_PATH]).toBeUndefined();
		const again = await ensureTraefikConfig(memoryHost(off), {
			swarmWorker: false,
			dashboard: null,
		});
		expect(again.changedMain).toBe(false);

		const on = { [MAIN_CONFIG_PATH]: toYaml(legacy) };
		await ensureTraefikConfig(memoryHost(on), {
			swarmWorker: false,
			dashboard: USERS,
		});
		expect(mainOf(on).api).toEqual({ dashboard: true });
		expect(mainOf(on).entryPoints?.traefik).toEqual({
			address: ":8080",
			http: { middlewares: [STRIP] },
		});
		expect(routingOf(on)).toEqual(dashboardRoutingConfig(USERS));
	});

	test("with the dashboard off the API is not enabled, so api@internal does not exist", async () => {
		const fresh: Record<string, string> = {};
		await ensureTraefikConfig(memoryHost(fresh), {
			swarmWorker: false,
			dashboard: null,
		});
		expect(mainOf(fresh)).not.toHaveProperty("api");

		// What 0.2.0 and earlier wrote for a dashboard that is off.
		const earlier = {
			[MAIN_CONFIG_PATH]: toYaml({
				...mainTraefikConfig(true),
				api: { dashboard: true },
			}),
		};
		const result = await ensureTraefikConfig(memoryHost(earlier), {
			swarmWorker: false,
			dashboard: null,
		});
		expect(result).toMatchObject({ changedMain: true, dashboard: false });
		expect(mainOf(earlier)).not.toHaveProperty("api");

		const files: Record<string, string> = {};
		const host = memoryHost(files);
		await ensureTraefikConfig(host, { swarmWorker: false, dashboard: USERS });
		expect(mainOf(files).api).toEqual({ dashboard: true });
		await ensureTraefikConfig(host, { swarmWorker: false, dashboard: null });
		expect(mainOf(files)).not.toHaveProperty("api");
	});

	test("switching the dashboard off removes its entry point and its router", async () => {
		const files: Record<string, string> = {};
		const host = memoryHost(files);
		await ensureTraefikConfig(host, { swarmWorker: false, dashboard: USERS });
		const result = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: null,
		});
		expect(result).toMatchObject({ changedMain: true, dashboard: false });
		expect(Object.keys(mainOf(files).entryPoints ?? {})).toEqual([
			"web",
			"websecure",
		]);
		expect(files[DASHBOARD_CONFIG_PATH]).toBeUndefined();

		const custom = mainTraefikConfig(true);
		custom.entryPoints = {
			...custom.entryPoints,
			traefik: { address: ":9000", http: { middlewares: [STRIP] } },
		};
		const own = { [MAIN_CONFIG_PATH]: toYaml(custom) };
		expect(
			(
				await ensureTraefikConfig(memoryHost(own), {
					swarmWorker: false,
					dashboard: null,
				})
			).changedMain,
		).toBe(false);
		expect(mainOf(own).entryPoints?.traefik).toEqual({
			address: ":9000",
			http: { middlewares: [STRIP] },
		});
	});

	test("without a user to sign in, the dashboard is off", async () => {
		const files: Record<string, string> = {};
		const result = await ensureTraefikConfig(memoryHost(files), {
			swarmWorker: false,
			dashboard: [],
		});
		expect(result.dashboard).toBe(false);
		expect(mainOf(files).entryPoints?.traefik).toBeUndefined();
		expect(files[DASHBOARD_CONFIG_PATH]).toBeUndefined();
	});

	test("the installer keeps a dashboard that is behind its password and closes an open one", async () => {
		const files: Record<string, string> = {};
		const host = memoryHost(files);
		await ensureTraefikConfig(host, { swarmWorker: false, dashboard: USERS });
		expect(await dashboardProtected(host)).toBe(true);
		host.written.length = 0;
		const kept = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: "keep",
		});
		expect(kept).toMatchObject({ changedMain: false, dashboard: true });
		expect(host.written).toEqual([]);
		expect(routingOf(files)).toEqual(dashboardRoutingConfig(USERS));

		const legacy = {
			[MAIN_CONFIG_PATH]: toYaml({
				...mainTraefikConfig(true),
				api: { insecure: true, dashboard: true },
			}),
		};
		expect(await dashboardProtected(memoryHost(legacy))).toBe(false);
		const closed = await ensureTraefikConfig(memoryHost(legacy), {
			swarmWorker: false,
			dashboard: "keep",
		});
		expect(closed).toMatchObject({ changedMain: true, dashboard: false });
		expect(mainOf(legacy).api).toBeUndefined();
		expect(mainOf(legacy).entryPoints?.traefik).toBeUndefined();

		// The entry point without the router that asks for the password.
		const halfway = {
			[MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true, true)),
		};
		expect(await dashboardProtected(memoryHost(halfway))).toBe(false);
		expect(
			(
				await ensureTraefikConfig(memoryHost(halfway), {
					swarmWorker: false,
					dashboard: "keep",
				})
			).dashboard,
		).toBe(false);
		expect(mainOf(halfway).entryPoints?.traefik).toBeUndefined();
	});

	test("the file browser can't reach the dashboard's router", async () => {
		expect(() =>
			resolveTraefikPath(`dynamic/${DASHBOARD_CONFIG_FILE}`),
		).toThrow(/not accessible/);
		expect(resolveTraefikPath("dynamic/middlewares.yml")).toBe(
			"/etc/panara-cloud/traefik/dynamic/middlewares.yml",
		);
		const commands: string[] = [];
		await listTraefikFiles({
			run: async (command: string) => {
				commands.push(command);
				return "";
			},
		} as unknown as Host);
		expect(commands[0]).toContain(`-not -name ${DASHBOARD_CONFIG_FILE}`);
	});

	// A server's traefik.yml can be written by its organization; the agent
	// that reads it is shared.
	test("a Traefik config that cannot be read in bounded time is refused at once", async () => {
		const keys = Array.from({ length: 20_000 }, (_, i) => `k${i}: 1`);
		const aliases = ["l0: &l0 [a, a]"];
		for (let i = 1; i <= 40; i++) {
			aliases.push(`l${i}: &l${i} [*l${i - 1}, *l${i - 1}]`);
		}
		const started = performance.now();
		expect(
			Object.keys(
				(await readYaml<Record<string, number>>(
					memoryHost({ "/t.yml": keys.join("\n") }),
					"/t.yml",
				)) ?? {},
			),
		).toHaveLength(20_000);
		await expect(
			readYaml(memoryHost({ "/t.yml": aliases.join("\n") }), "/t.yml"),
		).rejects.toThrow(/written out, the file is larger than 512 KiB/);
		await expect(
			ensureTraefikConfig(
				memoryHost({ [MAIN_CONFIG_PATH]: aliases.join("\n") }),
				{ swarmWorker: false, dashboard: null },
			),
		).rejects.toThrow(/written out, the file is larger than 512 KiB/);
		expect(performance.now() - started).toBeLessThan(5000);
	});

	test("the dashboard port is published on the host's loopback only", () => {
		const settings = containerSettings(
			[],
			{
				env: null,
				additionalPorts: [],
				dashboard: true,
			},
			"traefik:v3@sha256:00",
		);
		expect(settings.HostConfig?.PortBindings?.["8080/tcp"]).toEqual([
			{ HostPort: "8080", HostIp: "127.0.0.1" },
		]);
		expect(settings.HostConfig?.PortBindings?.["443/tcp"]).toEqual([
			{ HostPort: "443" },
		]);
	});
});

describe("traefik image", () => {
	test("a local traefik tag without a registry digest is pulled over, never run", async () => {
		const digest = `sha256:${"ef".repeat(32)}`;
		const pulls: string[] = [];
		const docker = {
			getImage: () => ({
				inspect: async () => ({
					Id: "sha256:built-by-a-tenant",
					RepoDigests: pulls.length ? [`traefik@${digest}`] : [],
				}),
			}),
			pull: async (ref: string) => {
				pulls.push(ref);
				return {};
			},
			modem: {
				followProgress: (_: unknown, done: (e: null, ev: []) => void) =>
					done(null, []),
			},
		};
		const host = { docker: () => docker } as unknown as Host;
		const image = await ensureTraefikImage(host);
		expect(pulls).toHaveLength(1);
		expect(image).toMatch(new RegExp(`^traefik:v[^@]+@${digest}$`));
		expect(
			containerSettings(
				[],
				{ env: null, additionalPorts: [], dashboard: false },
				image,
			).Image,
		).toBe(image);
	});
});
