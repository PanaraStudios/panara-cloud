import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import type { ExecOptions, Host } from "../host";
import {
	CLEANUP_COMMANDS,
	cleanupCommandsFor,
	cleanupFailure,
	containerListFilters,
	dockerSafeExec,
	nodeTlsStatus,
	parseSwarmServices,
	parseSwarmTasks,
	runCleanup,
} from "./docker";
import { auditScript, setupScript, validateScript } from "./setup";
import { DOCKER_PREAMBLE, SUDO_PREAMBLE } from "./shell";
import {
	addDomainsToCompose,
	buildServiceRoutingConfig,
	type ComposeSpec,
	type RoutingDomain,
	routingFilePath,
} from "./traefik";
import {
	PANEL_CONFIG_PATH,
	type PanelRouting,
	panelPathRoutes,
	panelRoutingConfig,
	toYaml,
	writtenPanelRouting,
} from "./traefik/config";
import { resolveTraefikPath } from "./traefik/files";

const domain = (fields: Partial<RoutingDomain> = {}): RoutingDomain => ({
	id: "d1",
	host: "app.example.com",
	path: "/",
	port: 3000,
	https: false,
	certificateType: "none",
	internalPath: "/",
	stripPath: false,
	middlewares: [],
	enabled: true,
	...fields,
});

const bashSyntaxOk = (script: string) =>
	spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });

describe("service routing", () => {
	test("https domains get a redirect-only web router and a TLS router", () => {
		const config = buildServiceRoutingConfig({
			appName: "web",
			domains: [
				domain({
					https: true,
					certificateType: "letsencrypt",
					path: "/api",
					stripPath: true,
					internalPath: "/v1",
					middlewares: ["ratelimit@file"],
				}),
			],
			redirects: [
				{ id: "r1", regex: "^/a", replacement: "/b", permanent: true },
			],
			basicAuth: [{ username: "u", passwordHash: "$apr1$x$y" }],
		});
		expect(config?.http?.routers?.["web-router-d1"]).toEqual({
			rule: "Host(`app.example.com`) && PathPrefix(`/api`)",
			service: "web-service-d1",
			entryPoints: ["web"],
			middlewares: ["redirect-to-https"],
		});
		expect(config?.http?.routers?.["web-router-websecure-d1"]).toEqual({
			rule: "Host(`app.example.com`) && PathPrefix(`/api`)",
			service: "web-service-d1",
			entryPoints: ["websecure"],
			middlewares: [
				"stripprefix-web-d1",
				"addprefix-web-d1",
				"redirect-web-r1",
				"auth-web",
				"ratelimit@file",
			],
			tls: { certResolver: "letsencrypt" },
		});
		expect(config?.http?.services?.["web-service-d1"]).toEqual({
			loadBalancer: {
				servers: [{ url: "http://web:3000" }],
				passHostHeader: true,
			},
		});
		expect(config?.http?.middlewares).toEqual({
			"stripprefix-web-d1": { stripPrefix: { prefixes: ["/api"] } },
			"addprefix-web-d1": { addPrefix: { prefix: "/v1" } },
			"redirect-web-r1": {
				redirectRegex: { regex: "^/a", replacement: "/b", permanent: true },
			},
			"auth-web": { basicAuth: { removeHeader: true, users: ["u:$apr1$x$y"] } },
		});
	});

	test("disabled domains are dropped and no domains means no file", () => {
		expect(
			buildServiceRoutingConfig({
				appName: "web",
				domains: [domain({ enabled: false })],
				redirects: [],
				basicAuth: [],
			}),
		).toBeNull();
	});

	test("IDN hosts become punycode and custom entrypoints carry TLS", () => {
		const config = buildServiceRoutingConfig({
			appName: "web",
			upstreamHost: "web-blue",
			domains: [
				domain({ host: "тест.рф", customEntrypoint: "alt", https: true }),
			],
			redirects: [],
			basicAuth: [],
		});
		expect(config?.http?.routers?.["web-router-d1"]).toMatchObject({
			rule: "Host(`xn--e1aybc.xn--p1ai`)",
			entryPoints: ["alt"],
			tls: {},
		});
		expect(config?.http?.routers?.["web-router-websecure-d1"]).toBeUndefined();
		expect(
			config?.http?.services?.["web-service-d1"]?.loadBalancer.servers,
		).toEqual([{ url: "http://web-blue:3000" }]);
	});

	test("app names and Traefik file paths can't escape their directories", () => {
		expect(() => routingFilePath("../etc")).toThrow();
		expect(routingFilePath("web-1")).toBe(
			"/etc/panara-cloud/traefik/dynamic/web-1.yml",
		);
		expect(() => resolveTraefikPath("../../etc/shadow")).toThrow();
		expect(() => resolveTraefikPath("dynamic/acme.json")).toThrow();
		expect(() =>
			resolveTraefikPath("dynamic/certificates/certificate-ab12/privkey.key"),
		).toThrow(/not accessible/);
		expect(() =>
			resolveTraefikPath("dynamic/./certificates/c/../c/privkey.key"),
		).toThrow(/not accessible/);
		expect(
			resolveTraefikPath("dynamic/certificates/certificate-ab12/chain.crt"),
		).toBe(
			"/etc/panara-cloud/traefik/dynamic/certificates/certificate-ab12/chain.crt",
		);
		expect(resolveTraefikPath("dynamic/x.yml")).toBe(
			"/etc/panara-cloud/traefik/dynamic/x.yml",
		);
	});

	test("panel routing redirects to HTTPS when enabled", () => {
		const config = panelRoutingConfig({
			host: "panel.example.com",
			https: true,
			certificateType: "letsencrypt",
		});
		expect(
			config?.http?.routers?.["panara-cloud-router-app"]?.middlewares,
		).toEqual(["redirect-to-https"]);
		expect(
			config?.http?.routers?.["panara-cloud-router-app-secure"]?.tls,
		).toEqual({
			certResolver: "letsencrypt",
		});
		expect(
			panelRoutingConfig({ host: null, https: false, certificateType: "none" }),
		).toBeNull();
	});
});

describe("panel path routes", () => {
	const routes = panelPathRoutes({
		PANARA_CLOUD_CONVEX_UPSTREAM: "http://panara-cloud-convex:3210",
		PANARA_CLOUD_CONVEX_SITE_UPSTREAM: "http://panara-cloud-convex:3211",
		PANARA_CLOUD_LIVE_UPSTREAM: "http://panara-cloud-agent:7100",
	});

	test("only configured upstreams are routed", () => {
		expect(panelPathRoutes({})).toEqual([]);
		expect(routes.map((route) => route.prefix)).toEqual([
			"/convex",
			"/api/actions",
			"/convex-site",
			"/live",
		]);
	});

	test("Convex paths are stripped, /live is passed through", () => {
		const config = panelRoutingConfig(
			{
				host: "panel.example.com",
				https: true,
				certificateType: "letsencrypt",
			},
			routes,
		);
		const routers = config?.http?.routers ?? {};
		expect(routers["panara-cloud-router-convex-secure"]).toEqual({
			rule: "Host(`panel.example.com`) && PathPrefix(`/convex`)",
			service: "panara-cloud-service-convex",
			entryPoints: ["websecure"],
			middlewares: ["panara-cloud-strip-convex", "panara-cloud-inert-response"],
			tls: { certResolver: "letsencrypt" },
		});
		expect(routers["panara-cloud-router-convex"]?.middlewares).toEqual([
			"redirect-to-https",
		]);
		expect(routers["panara-cloud-router-live-secure"]?.middlewares).toBe(
			undefined,
		);
		expect(routers["panara-cloud-router-convex-actions-secure"]).toMatchObject({
			rule: "Host(`panel.example.com`) && PathPrefix(`/api/actions`)",
			service: "panara-cloud-service-convex-actions",
		});
		expect(
			routers["panara-cloud-router-convex-actions-secure"]?.middlewares,
		).toEqual(["panara-cloud-inert-response"]);
		expect(config?.http?.middlewares).toEqual({
			"panara-cloud-strip-convex": { stripPrefix: { prefixes: ["/convex"] } },
			"panara-cloud-strip-convex-site": {
				stripPrefix: { prefixes: ["/convex-site"] },
			},
			"panara-cloud-inert-response": {
				headers: {
					customResponseHeaders: {
						"Content-Security-Policy": "sandbox; default-src 'none'",
						"X-Content-Type-Options": "nosniff",
						"Content-Disposition": "attachment",
					},
				},
			},
		});
		expect(
			config?.http?.services?.["panara-cloud-service-live"]?.loadBalancer
				.servers,
		).toEqual([{ url: "http://panara-cloud-agent:7100" }]);
	});

	test("without HTTPS the strip middleware runs on the web entry point", () => {
		const config = panelRoutingConfig(
			{ host: "10.0.0.5", https: false, certificateType: "none" },
			routes,
		);
		expect(
			config?.http?.routers?.["panara-cloud-router-convex-site"]?.middlewares,
		).toEqual(["panara-cloud-strip-convex-site"]);
		expect(
			config?.http?.routers?.["panara-cloud-router-convex-site-secure"],
		).toBeUndefined();
	});
});

describe("what the Convex backend answers on the panel's address", () => {
	const routes = panelPathRoutes({
		PANARA_CLOUD_CONVEX_UPSTREAM: "http://panara-cloud-convex:3210",
		PANARA_CLOUD_CONVEX_SITE_UPSTREAM: "http://panara-cloud-convex:3211",
		PANARA_CLOUD_LIVE_UPSTREAM: "http://panara-cloud-agent:7100",
	});
	const inert = "panara-cloud-inert-response";

	test.each([
		{ https: true, certificateType: "letsencrypt" as const, suffix: "-secure" },
		{ https: false, certificateType: "none" as const, suffix: "" },
	])(
		"is never rendered or run by a browser (https: $https)",
		({ suffix, ...panel }) => {
			const config = panelRoutingConfig(
				{ host: "panel.example.com", ...panel },
				routes,
			);
			// With HTTPS the web entry point's routers only redirect.
			const routers = Object.entries(config?.http?.routers ?? {}).filter(
				([name]) => name.endsWith(suffix),
			);
			const toBackend = routers.filter(
				([, router]) =>
					config?.http?.services?.[router.service]?.loadBalancer.servers[0]
						?.url === "http://panara-cloud-convex:3210",
			);
			expect(toBackend.map(([name]) => name).sort()).toEqual(
				[
					`panara-cloud-router-convex${suffix}`,
					`panara-cloud-router-convex-actions${suffix}`,
				].sort(),
			);
			for (const [, router] of toBackend) {
				expect(router.middlewares).toContain(inert);
			}
			for (const [name, router] of routers) {
				if (toBackend.some(([backend]) => backend === name)) continue;
				expect(router.middlewares ?? []).not.toContain(inert);
			}
		},
	);

	test("a domain routed from Settings is written again in the current form", async () => {
		const files = new Map<string, string>();
		const host = {
			kind: "local",
			readFile: async (path: string) => files.get(path) ?? null,
			writeFile: async (path: string, content: string) => {
				files.set(path, content);
			},
		} as unknown as Host;
		expect(await writtenPanelRouting(host)).toBeNull();
		for (const panel of [
			{
				host: "panel.example.com",
				https: true,
				certificateType: "letsencrypt" as const,
			},
			{
				host: "panel.example.com",
				https: true,
				certificateType: "none" as const,
			},
			{ host: "10.0.0.5", https: false, certificateType: "none" as const },
		]) {
			const current = toYaml(panelRoutingConfig(panel, routes));
			// The file as written before the backend's routes carried the headers.
			const before = panelRoutingConfig(panel, routes);
			delete before?.http?.middlewares?.[inert];
			for (const router of Object.values(before?.http?.routers ?? {})) {
				router.middlewares = router.middlewares?.filter(
					(name) => name !== inert,
				);
			}
			files.set(PANEL_CONFIG_PATH, toYaml(before));
			expect(files.get(PANEL_CONFIG_PATH)).not.toContain("Content-Disposition");
			const written = await writtenPanelRouting(host);
			expect(written).toEqual(panel);
			expect(toYaml(panelRoutingConfig(written as PanelRouting, routes))).toBe(
				current,
			);
		}
	});
});

describe("compose labels", () => {
	test("adds labels to the routed service and joins panara-cloud-network", () => {
		const spec: ComposeSpec = {
			services: {
				web: {
					image: "nginx",
					labels: ["traefik.http.routers.app-d1-web.rule=old"],
				},
				db: { image: "postgres" },
			},
		};
		addDomainsToCompose(spec, {
			appName: "app",
			composeType: "docker-compose",
			domains: [
				domain({
					serviceName: "web",
					https: true,
					certificateType: "letsencrypt",
				}),
			],
		});
		const labels = spec.services?.web?.labels as string[];
		expect(labels).toContain("traefik.enable=true");
		expect(labels).toContain("traefik.docker.network=panara-cloud-network");
		expect(labels).toContain(
			"traefik.http.routers.app-d1-web.middlewares=redirect-to-https@file",
		);
		expect(labels).toContain(
			"traefik.http.routers.app-d1-websecure.tls.certresolver=letsencrypt",
		);
		expect(labels).not.toContain("traefik.http.routers.app-d1-web.rule=old");
		expect(spec.services?.web?.networks).toEqual([
			"panara-cloud-network",
			"default",
		]);
		expect(spec.services?.db?.networks).toBeUndefined();
		expect(spec.networks).toEqual({
			"panara-cloud-network": { external: true },
		});
	});

	test("stacks use deploy labels and the swarm network label", () => {
		const spec: ComposeSpec = { services: { web: { image: "nginx" } } };
		addDomainsToCompose(spec, {
			appName: "app",
			composeType: "stack",
			domains: [domain({ serviceName: "web" })],
		});
		expect(spec.services?.web?.labels).toBeUndefined();
		expect(spec.services?.web?.deploy?.labels).toContain(
			"traefik.swarm.network=panara-cloud-network",
		);
	});

	test("rejects domains for unknown services", () => {
		expect(() =>
			addDomainsToCompose(
				{ services: {} },
				{
					appName: "a",
					composeType: "stack",
					domains: [domain({ serviceName: "x" })],
				},
			),
		).toThrow(/does not exist/);
	});
});

describe("host scripts", () => {
	test("generated scripts are valid bash", () => {
		for (const script of [
			setupScript({ serverType: "deploy", advertiseAddr: "10.0.0.1" }),
			setupScript({ serverType: "build" }),
			`${SUDO_PREAMBLE}\n${DOCKER_PREAMBLE}\n${validateScript}`,
			`${SUDO_PREAMBLE}\n${auditScript}`,
			...cleanupCommandsFor("all"),
			...cleanupCommandsFor("patches"),
			...cleanupCommandsFor("monitoring"),
			dockerSafeExec("true"),
		]) {
			const result = bashSyntaxOk(script);
			expect(result.stderr).toBe("");
			expect(result.status).toBe(0);
		}
	});

	test("build servers skip swarm, network and Traefik", () => {
		const script = setupScript({ serverType: "build" });
		expect(script).not.toContain("docker swarm init");
		expect(script).not.toContain("network create");
		expect(setupScript({ serverType: "deploy" })).toContain(
			"network create --driver overlay --attachable panara-cloud-network",
		);
	});

	// What `apps/web/lib/docker-cleanup.ts` tells people each clean-up removes.
	const pruneCommands = (scope: Parameters<typeof cleanupCommandsFor>[0]) =>
		cleanupCommandsFor(scope).flatMap((script) =>
			script
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => /^\$DOCKER \w+ prune\b/.test(line)),
		);

	test("the nightly cleanup runs these prunes and never touches volumes", () => {
		expect(pruneCommands("all")).toEqual([
			"$DOCKER container prune --force",
			"$DOCKER image prune --all --force",
			"$DOCKER builder prune --all --force",
			"$DOCKER system prune --all --force",
		]);
		expect(cleanupCommandsFor("all").join("\n")).not.toMatch(/volume/);
	});

	test("each manual cleanup runs one prune; only 'volumes' deletes volumes", () => {
		expect(pruneCommands("containers")).toEqual([
			"$DOCKER container prune --force",
		]);
		expect(pruneCommands("images")).toEqual([
			"$DOCKER image prune --all --force",
		]);
		expect(pruneCommands("builders")).toEqual([
			"$DOCKER builder prune --all --force",
		]);
		expect(pruneCommands("system")).toEqual([
			"$DOCKER system prune --all --force",
			"$DOCKER builder prune --all --force",
		]);
		expect(pruneCommands("volumes")).toEqual([
			"$DOCKER volume prune --all --force",
		]);
		for (const scope of [
			"containers",
			"images",
			"builders",
			"system",
			"patches",
			"monitoring",
		] as const) {
			expect(cleanupCommandsFor(scope).join("\n")).not.toMatch(/volume/);
		}
	});

	test("patch and monitoring cleanups only touch their directories", () => {
		expect(cleanupCommandsFor("patches")).toEqual([
			"$SUDO rm -rf /etc/panara-cloud/patch-repos/* 2>/dev/null || true",
		]);
		const [monitoring] = cleanupCommandsFor("monitoring");
		expect(monitoring).toContain("rm -rf /etc/panara-cloud/monitoring");
		expect(monitoring).toContain("mkdir -p /etc/panara-cloud/monitoring");
		expect(cleanupCommandsFor("all").join("\n")).not.toContain("patch-repos");
	});
});

describe("swarm services", () => {
	test("hides the panel's own services and keeps the listed fields", () => {
		const output = [
			JSON.stringify({
				ID: "s1",
				Name: "web-abc",
				Mode: "replicated",
				Replicas: "1/1",
				Image: "nginx:1",
				Ports: "",
				Extra: "dropped",
			}),
			JSON.stringify({ ID: "s2", Name: "panara-cloud-monitoring" }),
			"not json",
		].join("\n");
		expect(parseSwarmServices(output)).toEqual([
			{
				ID: "s1",
				Name: "web-abc",
				Mode: "replicated",
				Replicas: "1/1",
				Image: "nginx:1",
				Ports: "",
			},
		]);
	});

	test("tasks keep name, node and state fields", () => {
		const [task] = parseSwarmTasks(
			JSON.stringify({
				ID: "t1",
				Name: "web-abc.1",
				Image: "nginx:1",
				Node: "node-1",
				DesiredState: "Running",
				CurrentState: "Running 2 hours ago",
				Error: "",
				Ports: "",
			}),
		);
		expect(task).toMatchObject({
			Name: "web-abc.1",
			Node: "node-1",
			CurrentState: "Running 2 hours ago",
		});
	});
});

describe("service containers", () => {
	test("filters by compose project, stack namespace or name", () => {
		expect(containerListFilters("shop", "docker-compose")).toEqual({
			label: ["com.docker.compose.project=shop"],
		});
		expect(containerListFilters("shop", "stack")).toEqual({
			label: ["com.docker.stack.namespace=shop"],
		});
		expect(containerListFilters("shop", undefined)).toEqual({
			label: ["com.docker.swarm.service.name=shop"],
		});
		expect(containerListFilters("shop", "swarm")).toEqual({
			label: ["com.docker.swarm.service.name=shop"],
		});
		expect(containerListFilters("panara-cloud", "standalone")).toEqual({
			name: ["panara-cloud"],
		});
	});

	test("an organization restriction adds its label", () => {
		expect(containerListFilters("shop", undefined, "org1")).toEqual({
			label: [
				"com.docker.swarm.service.name=shop",
				"panara-cloud.organization=org1",
			],
		});
		expect(containerListFilters("panara-cloud", "standalone", "org1")).toEqual({
			name: ["panara-cloud"],
			label: ["panara-cloud.organization=org1"],
		});
	});
});

describe("swarm nodes", () => {
	const tls = {
		TrustRoot: "root",
		CertIssuerSubject: "s",
		CertIssuerPublicKey: "k",
	};
	test("TLS status follows docker node ls", () => {
		expect(nodeTlsStatus(tls, tls)).toBe("Ready");
		expect(nodeTlsStatus({ ...tls, TrustRoot: "old" }, tls)).toBe(
			"Needs Rotation",
		);
		expect(nodeTlsStatus(undefined, tls)).toBe("Unknown");
		expect(nodeTlsStatus(tls, {})).toBe("Unknown");
	});
});

describe("cleanup outcome", () => {
	// A fake `docker` and an empty `ps` on PATH: the step runs in bash without
	// touching a real Docker or waiting for one to go idle.
	const bin = mkdtempSync(join(tmpdir(), "cleanup-step-"));
	afterAll(() => rmSync(bin, { recursive: true, force: true }));
	const tool = (name: string, body: string) => {
		const path = join(bin, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	};
	tool("ps", "exit 0");
	const runStep = (docker: string) =>
		spawnSync("bash", ["-c", dockerSafeExec(CLEANUP_COMMANDS.images)], {
			encoding: "utf8",
			env: { PATH: `${bin}:${process.env.PATH}`, DOCKER: docker },
		});

	test("a step whose command fails exits with its error last", () => {
		const result = runStep(
			tool("docker-denied", 'echo "sudo: a password is required" >&2; exit 1'),
		);
		expect(result.status).toBe(1);
		expect(result.stdout).not.toContain("Execution completed.");
		expect(result.stderr.trim().split("\n").at(-1)).toBe(
			"sudo: a password is required",
		);
	});

	test("a step whose command works still completes", () => {
		const result = runStep(
			tool("docker-ok", 'echo "Total reclaimed space: 0B"'),
		);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("Execution completed.");
	});

	const host = (codes: number[]) => {
		let call = 0;
		return {
			kind: "local",
			exec: async (_command: string, _options?: ExecOptions) => {
				const code = codes[call++] ?? 0;
				return {
					code,
					output: code === 0 ? "ok\n" : "sudo: a password is required\n",
				};
			},
		} as unknown as Host;
	};

	test("every step failing reads as nothing cleaned up", async () => {
		const outcome = await runCleanup(host([1, 1, 1, 1]), "all", () => {});
		expect(outcome.steps).toBe(4);
		expect(cleanupFailure(outcome)).toBe(
			"Nothing was cleaned up: all 4 steps failed (sudo: a password is required)",
		);
		const single = await runCleanup(host([1]), "images", () => {});
		expect(cleanupFailure(single)).toBe(
			"Cleanup failed: sudo: a password is required",
		);
	});

	test("some steps failing reads as partly cleaned up", async () => {
		const outcome = await runCleanup(host([0, 1, 0, 0]), "all", () => {});
		expect(cleanupFailure(outcome)).toBe(
			"Partly cleaned up: 1 of 4 steps failed (sudo: a password is required)",
		);
	});

	test("no failed step is no failure", async () => {
		const outcome = await runCleanup(host([0, 0, 0, 0]), "all", () => {});
		expect(cleanupFailure(outcome)).toBeNull();
	});
});
