import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { Host } from "../../host/types";
import {
	applyInternalHeaderStrip,
	ensureInternalHeaderStrip,
	ensureTraefikConfig,
	INTERNAL_HEADERS_PATH,
	MAIN_CONFIG_PATH,
	mainTraefikConfig,
	PANEL_CONFIG_PATH,
	panelRoutingConfig,
	toYaml,
	VIA_CONFIG_PATH,
	VIA_SECRET_PATH,
	writePanelRouting,
} from "./config";
import {
	listTraefikFiles,
	resolveTraefikPath,
	writeTraefikFile,
} from "./files";
import { buildServiceRoutingConfig } from "./routing";
import type { FileConfig, MainTraefikConfig } from "./types";

const STRIP = "panara-cloud-strip-internal@file";
const SECRET = "a".repeat(64);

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
			if (!removed || files[removed] === undefined) return "";
			delete files[removed];
			written.push(`rm ${removed}`);
			return "";
		},
	};
	return Object.assign(host as unknown as Host, { written, modes });
};

const yamlOf = <T>(files: Record<string, string>, path: string) =>
	parse(files[path] ?? "") as T;

type EntryPoint = { address?: string; http?: { middlewares?: string[] } };
const entryPointsOf = (config: MainTraefikConfig) =>
	(config.entryPoints ?? {}) as Record<string, EntryPoint>;

describe("the internal headers", () => {
	test("are removed on every entry point of a new host's config", () => {
		for (const dashboard of [false, true]) {
			const entryPoints = entryPointsOf(mainTraefikConfig(true, dashboard));
			expect(Object.keys(entryPoints).length).toBe(dashboard ? 3 : 2);
			for (const [name, entryPoint] of Object.entries(entryPoints)) {
				expect(entryPoint.http?.middlewares, name).toEqual([STRIP]);
			}
		}
		expect(
			(
				mainTraefikConfig(true).entryPoints?.websecure as Record<
					string,
					unknown
				>
			).http,
		).toEqual({
			tls: { certResolver: "letsencrypt" },
			middlewares: [STRIP],
		});
	});

	test("the strip middleware empties X-Panara-Via and the edge headers", async () => {
		const files: Record<string, string> = {};
		await ensureTraefikConfig(memoryHost(files), {
			swarmWorker: false,
			dashboard: null,
		});
		expect(yamlOf<FileConfig>(files, INTERNAL_HEADERS_PATH)).toEqual({
			http: {
				middlewares: {
					"panara-cloud-strip-internal": {
						headers: {
							customRequestHeaders: {
								"X-Panara-Via": "",
								"X-Panara-Edge": "",
								"X-Panara-Edge-Verified": "",
							},
						},
					},
				},
			},
		});
	});

	test("hand-made entry points get it first and keep their own middlewares", () => {
		const config: MainTraefikConfig = {
			entryPoints: {
				web: { address: ":80" },
				custom: {
					address: ":8443",
					http: { middlewares: ["own@file", STRIP], tls: {} },
				},
				mqtt: { address: ":1883/tcp" },
				dns: { address: ":53/udp" },
			},
		};
		expect(applyInternalHeaderStrip(config)).toBe(true);
		const entryPoints = entryPointsOf(config);
		expect(entryPoints.web?.http?.middlewares).toEqual([STRIP]);
		expect(entryPoints.custom?.http).toEqual({
			middlewares: [STRIP, "own@file"],
			tls: {},
		});
		expect(entryPoints.mqtt?.http?.middlewares).toEqual([STRIP]);
		expect(entryPoints.dns).toEqual({ address: ":53/udp" });
		expect(applyInternalHeaderStrip(config)).toBe(false);
	});

	test("an existing config gets it, after the file that defines it", async () => {
		const before = mainTraefikConfig(true) as MainTraefikConfig;
		for (const entryPoint of Object.values(entryPointsOf(before))) {
			delete entryPoint.http?.middlewares;
		}
		const files = { [MAIN_CONFIG_PATH]: toYaml(before) };
		const host = memoryHost(files);
		const result = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: null,
		});
		expect(result.changedMain).toBe(true);
		expect(host.written.indexOf(INTERNAL_HEADERS_PATH)).toBeLessThan(
			host.written.indexOf(MAIN_CONFIG_PATH),
		);
		const main = yamlOf<MainTraefikConfig>(files, MAIN_CONFIG_PATH);
		expect(entryPointsOf(main).web?.http?.middlewares).toEqual([STRIP]);
		expect(entryPointsOf(main).websecure?.http?.middlewares).toEqual([STRIP]);

		host.written.length = 0;
		const again = await ensureTraefikConfig(host, {
			swarmWorker: false,
			dashboard: null,
		});
		expect(again.changedMain).toBe(false);
		expect(host.written).toEqual([]);
	});

	test("without a restart, the main config names it from the next start", async () => {
		const files = {
			[MAIN_CONFIG_PATH]: toYaml({ entryPoints: { web: { address: ":80" } } }),
		};
		const host = memoryHost(files);
		expect(await ensureInternalHeaderStrip(host)).toBe(true);
		expect(host.written).toEqual([
			INTERNAL_HEADERS_PATH,
			`${MAIN_CONFIG_PATH}.bak`,
			MAIN_CONFIG_PATH,
		]);
		expect(await ensureInternalHeaderStrip(host)).toBe(false);
		expect(await ensureInternalHeaderStrip(memoryHost({}))).toBe(false);
	});

	test("a main config saved in the file browser keeps it on every entry point", async () => {
		const files: Record<string, string> = {};
		const host = memoryHost(files);
		await writeTraefikFile(
			host,
			"traefik.yml",
			"entryPoints:\n  web:\n    address: ':80'\n  extra:\n    address: ':9000'\n",
		);
		const main = yamlOf<MainTraefikConfig>(files, MAIN_CONFIG_PATH);
		expect(entryPointsOf(main).web?.http?.middlewares).toEqual([STRIP]);
		expect(entryPointsOf(main).extra?.http?.middlewares).toEqual([STRIP]);
		expect(files[INTERNAL_HEADERS_PATH]).toContain("X-Panara-Via");
		await writeTraefikFile(host, "dynamic/mine.yml", "http: {}\n");
		expect(
			files[`${MAIN_CONFIG_PATH.replace("traefik.yml", "")}dynamic/mine.yml`],
		).toBe("http: {}\n");
	});
});

describe("the panel's via header", () => {
	const panel = (https: boolean) => ({
		host: "panel.example.com",
		https,
		certificateType: https ? ("letsencrypt" as const) : ("none" as const),
	});
	const routes = [
		{
			name: "convex",
			prefix: "/convex",
			url: "http://panara-cloud-convex:3210",
			stripPrefix: true,
			inert: true,
		},
	];

	test("only the routers to the web service set it", () => {
		const http = panelRoutingConfig(panel(false), routes, true);
		expect(
			http?.http?.routers?.["panara-cloud-router-app"]?.middlewares,
		).toEqual(["panara-cloud-via"]);
		const https = panelRoutingConfig(panel(true), routes, true);
		const routers = https?.http?.routers ?? {};
		expect(routers["panara-cloud-router-app"]?.middlewares).toEqual([
			"redirect-to-https",
		]);
		expect(routers["panara-cloud-router-app-secure"]?.middlewares).toEqual([
			"panara-cloud-via",
		]);
		for (const [name, router] of Object.entries(routers)) {
			if (name.startsWith("panara-cloud-router-app")) continue;
			expect(router.middlewares ?? [], name).not.toContain("panara-cloud-via");
		}
		const without = panelRoutingConfig(panel(true), routes);
		expect(JSON.stringify(without)).not.toContain("panara-cloud-via");
	});

	test("the secret is read on the host and written to a file of its own", async () => {
		const files: Record<string, string> = { [VIA_SECRET_PATH]: `${SECRET}\n` };
		const host = memoryHost(files);
		expect(await writePanelRouting(host, panel(true))).toEqual({ via: true });
		expect(host.written.indexOf(VIA_CONFIG_PATH)).toBeLessThan(
			host.written.indexOf(PANEL_CONFIG_PATH),
		);
		expect(host.modes[VIA_CONFIG_PATH]).toBe(0o600);
		expect(yamlOf<FileConfig>(files, VIA_CONFIG_PATH)).toEqual({
			http: {
				middlewares: {
					"panara-cloud-via": {
						headers: { customRequestHeaders: { "X-Panara-Via": SECRET } },
					},
				},
			},
		});
		expect(files[PANEL_CONFIG_PATH]).not.toContain(SECRET);
		expect(files[PANEL_CONFIG_PATH]).toContain("panara-cloud-via");

		host.written.length = 0;
		await writePanelRouting(host, { ...panel(false), host: null });
		expect(files[PANEL_CONFIG_PATH]).toBeUndefined();
		expect(files[VIA_CONFIG_PATH]).toBeUndefined();
		expect(host.written).toEqual([
			`rm ${PANEL_CONFIG_PATH}`,
			`rm ${VIA_CONFIG_PATH}`,
		]);
	});

	test("without a usable secret the panel is routed without it", async () => {
		for (const secret of [undefined, "", "short", `${"b".repeat(40)} x`]) {
			const files: Record<string, string> =
				secret === undefined ? {} : { [VIA_SECRET_PATH]: secret };
			const host = memoryHost(files);
			expect(await writePanelRouting(host, panel(true))).toEqual({
				via: false,
			});
			expect(files[PANEL_CONFIG_PATH]).toBeDefined();
			expect(files[PANEL_CONFIG_PATH]).not.toContain("panara-cloud-via");
			expect(files[VIA_CONFIG_PATH]).toBeUndefined();
		}
	});

	test("the file browser can't reach the via or strip files", async () => {
		for (const path of [
			"dynamic/__panel-via.yml",
			"dynamic/__internal-headers.yml",
		]) {
			expect(() => resolveTraefikPath(path)).toThrow(/not accessible/);
		}
		const commands: string[] = [];
		const host = {
			run: async (command: string) => {
				commands.push(command);
				return "";
			},
		} as unknown as Host;
		await listTraefikFiles(host);
		expect(commands[0]).toContain("-not -name __panel-via.yml");
		expect(commands[0]).toContain("-not -name __internal-headers.yml");
	});

	test("a domain can't give its router the via middleware", () => {
		const config = buildServiceRoutingConfig({
			appName: "shop",
			domains: [
				{
					id: "d1",
					host: "shop.example.com",
					path: "/",
					internalPath: "/",
					stripPath: false,
					port: 80,
					https: true,
					certificateType: "letsencrypt",
					middlewares: [
						"own@file",
						"panara-cloud-via",
						"Panara-Cloud-Via@file",
					],
					enabled: true,
				},
			],
			redirects: [],
			basicAuth: [],
		});
		const middlewares = Object.values(config?.http?.routers ?? {}).flatMap(
			(router) => router.middlewares ?? [],
		);
		expect(middlewares).toContain("own@file");
		expect(middlewares.join(",").toLowerCase()).not.toContain(
			"panara-cloud-via",
		);
	});
});
