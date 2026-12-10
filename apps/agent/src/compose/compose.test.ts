import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import type { RoutingDomain } from "../infra/traefik";
import {
	composeEnvPairs,
	composeLayout,
	envFileContent,
	sanitizeCommand,
	shellEnvContent,
} from "./command";
import { sharedNetworkNames } from "./policy";
import {
	addSuffixToAllProperties,
	listServices,
	parseCompose,
	type ResolveInput,
	resolveComposeSpec,
	stringifyCompose,
} from "./transforms";

const FIXTURE = `
services:
  web:
    image: nginx:alpine
    container_name: web
    depends_on: [db]
    links: ["db:database"]
    volumes:
      - data:/var/lib/data
      - logs/sub:/logs:ro
      - ./conf:/etc/conf
      - /srv/abs:/abs
      - \${HOME}/x:/x
      - type: volume
        source: cache
        target: /cache
      - type: bind
        source: ./b
        target: /b
    networks: [backend, panara-cloud-network]
    configs: [app_config, { source: other_config, target: /other }]
    secrets: [token]
  db:
    image: postgres:16
    depends_on:
      cache:
        condition: service_started
    networks:
      backend:
        aliases: [database]
        ipv4_address: 10.5.0.5
    volumes_from: ["web:ro", "container:legacy"]
  cache:
    image: redis
    network_mode: service:db
  worker:
    extends: { service: web }
volumes:
  data: {}
  logs: {}
  cache: {}
networks:
  backend: {}
  panara-cloud-network: { external: true }
configs:
  app_config: { file: ./app.conf }
  other_config: { file: ./other.conf }
secrets:
  token: { file: ./token }
`;

const domain = (fields: Partial<RoutingDomain> = {}): RoutingDomain => ({
	id: "d1",
	host: "app.example.com",
	path: "/",
	port: 80,
	https: false,
	certificateType: "none",
	internalPath: "/",
	stripPath: false,
	middlewares: [],
	enabled: true,
	serviceName: "web",
	...fields,
});

const input = (fields: Partial<ResolveInput> = {}): ResolveInput => ({
	composeId: "c1",
	name: "Shop $tack",
	appName: "shop-abc123",
	composeType: "docker-compose",
	organizationId: "org1",
	projectId: "p1",
	environmentId: "e1",
	randomize: false,
	suffix: "",
	isolatedDeployment: false,
	isolatedDeploymentsVolume: false,
	domains: [],
	serviceNetworks: [],
	...fields,
});

describe("randomize (collision suffixing)", () => {
	test("suffixes services, references, volumes, networks, configs and secrets", () => {
		const spec = addSuffixToAllProperties(parseCompose(FIXTURE), "x1");
		expect(Object.keys(spec.services ?? {})).toEqual([
			"web-x1",
			"db-x1",
			"cache-x1",
			"worker-x1",
		]);
		const web = spec.services?.["web-x1"];
		expect(web?.container_name).toBe("web-x1");
		expect(web?.depends_on).toEqual(["db-x1"]);
		expect(web?.links).toEqual(["db-x1:database"]);
		expect(web?.volumes).toEqual([
			"data-x1:/var/lib/data",
			"logs-x1/sub:/logs:ro",
			"./conf:/etc/conf",
			"/srv/abs:/abs",
			"${HOME}/x:/x",
			{ type: "volume", source: "cache-x1", target: "/cache" },
			{ type: "bind", source: "./b", target: "/b" },
		]);
		expect(web?.networks).toEqual(["backend-x1", "panara-cloud-network"]);
		expect(web?.configs).toEqual([
			"app_config-x1",
			{ source: "other_config-x1", target: "/other" },
		]);
		expect(web?.secrets).toEqual(["token-x1"]);

		const db = spec.services?.["db-x1"];
		expect(Object.keys(db?.depends_on as object)).toEqual(["cache-x1"]);
		expect(db?.networks).toEqual({
			"backend-x1": { aliases: ["database"], ipv4_address: "10.5.0.5" },
		});
		expect(db?.volumes_from).toEqual(["web-x1:ro", "container:legacy"]);
		expect(spec.services?.["cache-x1"]?.network_mode).toBe("service:db-x1");
		expect(spec.services?.["worker-x1"]?.extends).toEqual({
			service: "web-x1",
		});

		expect(Object.keys(spec.volumes ?? {})).toEqual([
			"data-x1",
			"logs-x1",
			"cache-x1",
		]);
		expect(Object.keys(spec.networks ?? {})).toEqual([
			"backend-x1",
			"panara-cloud-network",
		]);
		expect(Object.keys(spec.configs as object)).toEqual([
			"app_config-x1",
			"other_config-x1",
		]);
		expect(Object.keys(spec.secrets as object)).toEqual(["token-x1"]);
	});

	test("a domain saved before Randomize names was switched still routes", () => {
		const labelsOf = (
			spec: ReturnType<typeof resolveComposeSpec>,
			name: string,
		) => JSON.stringify(spec.services?.[name]?.labels ?? []);
		// Saved as `web`, deployed randomized: follows to `web-1a2b3c4d`.
		const on = resolveComposeSpec(
			parseCompose(FIXTURE),
			input({ randomize: true, suffix: "1a2b3c4d", domains: [domain()] }),
		);
		expect(labelsOf(on, "web-1a2b3c4d")).toContain("Host(`app.example.com`)");
		// Saved as `web-1a2b3c4d`, randomize switched off again: follows back.
		const off = resolveComposeSpec(
			parseCompose(FIXTURE),
			input({
				randomize: false,
				suffix: "1a2b3c4d",
				domains: [domain({ serviceName: "web-1a2b3c4d" })],
			}),
		);
		expect(labelsOf(off, "web")).toContain("Host(`app.example.com`)");
		// A service that exists under neither name still fails clearly.
		expect(() =>
			resolveComposeSpec(
				parseCompose(FIXTURE),
				input({ domains: [domain({ serviceName: "nope" })] }),
			),
		).toThrow(/does not exist/);
	});

	test("a removed service is never mistaken for another one", () => {
		// The user's own suffix `api`, randomize off, `worker-api` removed from
		// the file: the domain must not move to `worker`.
		expect(() =>
			resolveComposeSpec(
				parseCompose(FIXTURE),
				input({
					randomize: false,
					suffix: "api",
					domains: [domain({ serviceName: "worker-api" })],
				}),
			),
		).toThrow(/"worker-api" which does not exist/);
		// Isolated deployments keep plain names: a domain saved while the
		// suffix applied goes back to the plain service.
		const isolated = resolveComposeSpec(
			parseCompose(FIXTURE),
			input({
				randomize: true,
				suffix: "1a2b3c4d",
				isolatedDeployment: true,
				domains: [domain({ serviceName: "web-1a2b3c4d" })],
			}),
		);
		expect(JSON.stringify(isolated.services?.web?.labels)).toContain(
			"Host(`app.example.com`)",
		);
	});

	test("listServices reflects randomization but not isolation", () => {
		const spec = parseCompose(FIXTURE);
		expect(
			listServices(spec, { ...input(), randomize: true, suffix: "x1" }),
		).toContain("web-x1");
		expect(
			listServices(spec, {
				...input(),
				randomize: true,
				suffix: "x1",
				isolatedDeployment: true,
			}),
		).toEqual(["web", "db", "cache", "worker"]);
		expect(Object.keys(spec.services ?? {})).toContain("web");
	});
});

describe("parseCompose", () => {
	const expanding = (levels: number) =>
		`${[
			"services: {}",
			"l0: &l0 {a: 1}",
			...Array.from(
				{ length: levels },
				(_, i) => `l${i + 1}: &l${i + 1} {<<: [*l${i}, *l${i}]}`,
			),
		].join("\n")}\n`;

	// 18 levels first: if the bound is ever lost that takes about a minute
	// and fails here, where 40 levels would never return.
	test.each([18, 40])(
		"merge keys nested %i levels deep are refused at once, with the reason",
		(levels) => {
			const started = performance.now();
			expect(() => parseCompose(expanding(levels))).toThrow(
				"Once its anchors and merge keys (<<) are written out, the file is larger than 512 KiB, the largest YAML file the panel reads. Repeat fewer or smaller blocks, or nest fewer anchors inside each other.",
			);
			expect(performance.now() - started).toBeLessThan(2000);
		},
	);

	test("a file over the size limit is refused before it is read", () => {
		const started = performance.now();
		expect(() =>
			parseCompose(`services: {}\nx-pad: ${"x".repeat(512 * 1024)}\n`),
		).toThrow(
			"The file is larger than 512 KiB, the largest YAML file the panel reads.",
		);
		expect(performance.now() - started).toBeLessThan(200);
	});

	test("a block merged into 30 services resolves, renders and reads back the same", () => {
		const text = [
			"x-env: &env",
			"  TZ: UTC",
			"x-common: &common",
			"  restart: always",
			"  logging: {driver: json-file, options: {max-size: 10m}}",
			"  environment: *env",
			"  healthcheck: &health {test: [CMD, 'true'], interval: 30s}",
			"services:",
			...Array.from({ length: 30 }, (_, i) => [
				`  app${i}:`,
				"    <<: *common",
				`    image: registry.example.com/app${i}:1`,
			]).flat(),
		].join("\n");
		const source = parseCompose(text);
		expect(Object.keys(source.services ?? {})).toHaveLength(30);
		expect(source.services?.app29).toEqual({
			restart: "always",
			logging: { driver: "json-file", options: { "max-size": "10m" } },
			environment: { TZ: "UTC" },
			healthcheck: { test: ["CMD", "true"], interval: "30s" },
			image: "registry.example.com/app29:1",
		});
		const rendered = stringifyCompose(resolveComposeSpec(source, input()));
		const again = parseCompose(rendered);
		expect(Object.keys(again.services ?? {})).toHaveLength(30);
		expect(again.services?.app0?.environment).toEqual({ TZ: "UTC" });
		expect(again.services?.app29?.restart).toBe("always");
	});
});

describe("resolveComposeSpec", () => {
	test("docker compose: Traefik labels, panara-cloud-network and Panara Cloud labels", () => {
		const spec = resolveComposeSpec(
			parseCompose(
				"services:\n  web:\n    image: nginx\n  db:\n    image: postgres\n",
			),
			input({
				domains: [domain({ https: true, certificateType: "letsencrypt" })],
			}),
		);
		const web = spec.services?.web;
		const labels = web?.labels as string[];
		expect(labels).toContain("traefik.enable=true");
		expect(labels).toContain("traefik.docker.network=panara-cloud-network");
		expect(labels).toContain(
			"traefik.http.routers.shop-abc123-d1-web.rule=Host(`app.example.com`)",
		);
		expect(labels).toContain(
			"traefik.http.routers.shop-abc123-d1-websecure.tls.certresolver=letsencrypt",
		);
		expect(labels).toContain("panara-cloud.managed=true");
		expect(labels).toContain("panara-cloud.service.kind=compose");
		expect(labels).toContain("panara-cloud.service.id=c1");
		expect(labels).toContain("panara-cloud.service.name=Shop $$tack");
		expect(labels).toContain("panara-cloud.compose.service=web");
		expect(web?.networks).toEqual(["panara-cloud-network", "default"]);
		expect(spec.services?.db?.networks).toBeUndefined();
		expect(spec.services?.db?.labels).toContain(
			"panara-cloud.compose.service=db",
		);
		expect(spec.networks).toEqual({
			"panara-cloud-network": { external: true },
		});
	});

	test("docker compose services without a restart policy get unless-stopped", () => {
		const spec = resolveComposeSpec(
			parseCompose(
				[
					"services:",
					"  web:",
					"    image: nginx",
					"    depends_on:",
					"      migrate:",
					"        condition: service_completed_successfully",
					"      db:",
					"        condition: service_started",
					"  db:",
					"    image: postgres",
					"    restart: always",
					"  worker:",
					"    image: busybox",
					'    restart: "no"',
					"  migrate:",
					"    image: busybox",
					"  limited:",
					"    image: busybox",
					"    deploy:",
					"      restart_policy:",
					"        condition: on-failure",
					"",
				].join("\n"),
			),
			input(),
		);
		const restart = Object.fromEntries(
			Object.entries(spec.services ?? {}).map(([name, service]) => [
				name,
				service.restart,
			]),
		);
		expect(restart).toEqual({
			web: "unless-stopped",
			db: "always",
			worker: "no",
			migrate: undefined,
			limited: undefined,
		});
	});

	test("stacks keep Swarm's restart policy", () => {
		const spec = resolveComposeSpec(
			parseCompose("services:\n  web:\n    image: nginx\n"),
			input({ composeType: "stack" }),
		);
		expect(spec.services?.web?.restart).toBeUndefined();
	});

	test("redeploying a resolved file does not duplicate labels", () => {
		const options = input({ domains: [domain()] });
		const once = resolveComposeSpec(
			parseCompose("services:\n  web:\n    image: nginx\n"),
			options,
		);
		const twice = resolveComposeSpec(
			parseCompose(stringifyCompose(once)),
			options,
		);
		const labels = (spec: typeof once) =>
			[...((spec.services?.web?.labels as string[]) ?? [])].sort();
		expect(labels(twice)).toEqual(labels(once));
		expect(new Set(labels(twice)).size).toBe(labels(twice).length);
	});

	test("stacks label the service through deploy.labels", () => {
		const spec = resolveComposeSpec(
			parseCompose("services:\n  web:\n    image: nginx\n"),
			input({ composeType: "stack", domains: [domain()] }),
		);
		const deployLabels = spec.services?.web?.deploy?.labels as string[];
		expect(deployLabels).toContain(
			"traefik.swarm.network=panara-cloud-network",
		);
		expect(deployLabels).toContain(
			"traefik.http.services.shop-abc123-d1-web.loadbalancer.server.port=80",
		);
		expect(deployLabels).toContain("panara-cloud.service.id=c1");
		expect(spec.services?.web?.labels).toContain("panara-cloud.service.id=c1");
	});

	test("isolated deployments join their own network instead of panara-cloud-network", () => {
		const spec = resolveComposeSpec(
			parseCompose(FIXTURE),
			input({
				isolatedDeployment: true,
				isolatedDeploymentsVolume: true,
				randomize: true,
				suffix: "ignored",
				domains: [domain()],
			}),
		);
		expect(spec.networks?.["shop-abc123"]).toEqual({
			name: "shop-abc123",
			external: true,
		});
		const web = spec.services?.web;
		expect(web?.networks).toEqual([
			"backend",
			"panara-cloud-network",
			"shop-abc123",
		]);
		expect(web?.labels).toContain("traefik.docker.network=shop-abc123");
		expect(spec.services?.db?.networks).toHaveProperty("shop-abc123");
		expect(spec.services?.cache?.networks).toBeUndefined();
		expect(spec.services?.worker?.networks).toEqual(["shop-abc123"]);
		expect((web?.volumes as unknown[])[0]).toBe(
			"data-shop-abc123:/var/lib/data",
		);
		expect(Object.keys(spec.volumes ?? {})).toContain("data-shop-abc123");
	});

	test("service networks can detach a service from panara-cloud-network", () => {
		const spec = resolveComposeSpec(
			parseCompose(
				"services:\n  web:\n    image: nginx\n  api:\n    image: api\n",
			),
			input({
				domains: [domain()],
				serviceNetworks: [
					{
						serviceName: "web",
						networks: ["edge"],
						detachPanaraCloudNetwork: true,
					},
					{
						serviceName: "api",
						networks: ["edge"],
						detachPanaraCloudNetwork: false,
					},
				],
			}),
		);
		expect(spec.services?.web?.networks).toEqual(["edge"]);
		expect(spec.services?.web?.labels).not.toContain(
			"traefik.docker.network=panara-cloud-network",
		);
		expect(spec.services?.api?.networks).toEqual(["edge", "default"]);
		expect(spec.networks).toEqual({ edge: { external: true } });
	});

	test("an isolated stack's service networks are declared, panara-cloud-network is left as the file has it", () => {
		const spec = resolveComposeSpec(
			parseCompose(
				"services:\n  web:\n    image: nginx\n  api:\n    image: api\n",
			),
			input({
				isolatedDeployment: true,
				domains: [domain()],
				serviceNetworks: [
					{
						serviceName: "api",
						networks: ["edge"],
						detachPanaraCloudNetwork: false,
					},
				],
			}),
		);
		expect(spec.services?.api?.networks).toEqual([
			"shop-abc123",
			"edge",
			"default",
		]);
		expect(spec.networks).toEqual({
			"shop-abc123": { name: "shop-abc123", external: true },
			edge: { external: true },
		});
	});

	test("an isolated catalogue stack puts no name on a shared network; turned off, only the routed service is there", () => {
		const catalogue = parseCompose(
			"services:\n  app:\n    image: ghost:6\n    environment:\n      database__connection__host: db\n    depends_on: [db]\n  db:\n    image: mysql:8\n",
		);
		const routed = [domain({ serviceName: "app", port: 2368 })];
		const isolated = resolveComposeSpec(
			catalogue,
			input({ isolatedDeployment: true, domains: routed }),
		);
		expect(sharedNetworkNames(isolated, "shop-abc123")).toEqual([]);
		expect(isolated.services?.app?.networks).toEqual(["shop-abc123"]);
		expect(isolated.services?.db?.networks).toEqual(["shop-abc123"]);
		const shared = resolveComposeSpec(catalogue, input({ domains: routed }));
		expect(
			sharedNetworkNames(shared, "shop-abc123").map(({ name }) => name),
		).toEqual(["app"]);
	});

	test("domains must name an existing service", () => {
		expect(() =>
			resolveComposeSpec(
				parseCompose("services:\n  web:\n    image: nginx\n"),
				input({ domains: [domain({ serviceName: "api" })] }),
			),
		).toThrow(/does not exist/);
		expect(() => parseCompose("")).toThrow(/empty/);
	});
});

describe("commands and files", () => {
	const commandInput = {
		appName: "shop-abc123",
		composeType: "docker-compose" as const,
		command: "",
		createEnvFile: true,
		pullImages: false,
		hasMounts: false,
	};

	test("layout keeps the compose file inside the code directory", () => {
		const raw = composeLayout({
			appName: "shop-abc123",
			sourceType: "raw",
			composePath: "../../etc/passwd",
		});
		expect(raw.composeFile).toBe(
			"/etc/panara-cloud/compose/shop-abc123/code/docker-compose.yml",
		);
		expect(raw.envFileRelative).toBe(".env");
		const git = composeLayout({
			appName: "shop-abc123",
			sourceType: "git",
			composePath: "./deploy/compose.yml",
		});
		expect(git.composeFileRelative).toBe("deploy/compose.yml");
		expect(git.envFile).toBe(
			"/etc/panara-cloud/compose/shop-abc123/code/deploy/.env",
		);
		expect(() =>
			composeLayout({
				appName: "shop-abc123",
				sourceType: "git",
				composePath: "deploy/../../x.yml",
			}),
		).toThrow(/Invalid compose path/);
		expect(() =>
			composeLayout({ appName: "../x", sourceType: "raw", composePath: "" }),
		).toThrow(/Invalid appName/);
	});

	test("a custom command written like the default the panel shows runs once through docker", () => {
		// Settings shows "Default: docker compose -p … up -d …"; the agent runs
		// `docker <command>`.
		expect(
			sanitizeCommand("docker compose -p x -f docker-compose.yml up -d --wait"),
		).toBe("compose -p x -f docker-compose.yml up -d --wait");
		expect(sanitizeCommand("  docker   compose -p x up -d")).toBe(
			"compose -p x up -d",
		);
		// Without the word it is taken as before, and chained commands keep theirs.
		expect(sanitizeCommand("compose -p x up -d")).toBe("compose -p x up -d");
		expect(
			sanitizeCommand("docker compose -p x pull && docker compose -p x up -d"),
		).toBe("compose -p x pull && docker compose -p x up -d");
		// Only the leading word: a project called docker stays one.
		expect(sanitizeCommand("compose -p docker up -d")).toBe(
			"compose -p docker up -d",
		);
	});

	test("custom commands cannot escape to the shell", () => {
		for (const bad of [
			"compose up; rm -rf /",
			"compose up | tee x",
			"compose up $(id)",
			"compose up `id`",
			"compose up & sleep 1",
			"compose up && rm -rf /",
		]) {
			expect(() => sanitizeCommand(bad)).toThrow();
		}
	});

	test("env files: compose escaping, raw for stacks, shell exports", () => {
		const pairs = composeEnvPairs({
			appName: "shop-abc123",
			env: 'PASSWORD=pa$$"w\nREF=${{project.SHARED}}',
			projectEnv: "SHARED=from-project",
			environmentEnv: "",
			randomize: true,
			suffix: "x1",
		});
		expect(pairs).toEqual([
			"APP_NAME=shop-abc123",
			"COMPOSE_PROJECT_NAME=shop-abc123",
			'PASSWORD=pa$$"w',
			"REF=from-project",
			"COMPOSE_PREFIX=x1",
		]);
		expect(envFileContent(pairs, "docker-compose")).toContain(
			'PASSWORD="pa\\$\\$\\"w"',
		);
		expect(envFileContent(pairs, "stack")).toContain('PASSWORD=pa$$"w');
		const script = `set -e\n${shellEnvContent(pairs)}printf '%s' "$PASSWORD"`;
		const run = spawnSync("bash", ["-c", script], { encoding: "utf8" });
		expect(run.stdout).toBe('pa$$"w');
	});
});
