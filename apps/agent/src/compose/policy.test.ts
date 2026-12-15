import { describe, expect, test } from "vitest";
import type { ExecOptions, Host } from "../host/types";
import { addDomainsToCompose } from "../infra/traefik";
import { TRAEFIK_CONTAINER } from "../lib/constants";
import { MONITORING_SERVICE } from "../live/monitoring";
import { CADVISOR_SERVICE_NAME, VECTOR_SERVICE_NAME } from "../platform/vector";
import { sanitizeCommand } from "./command";
import { type ComposeJobInput, deployCompose, startCompose } from "./host";
import { panelNetworkNames } from "./panelNames";
import {
	assertCommandPolicy,
	assertComposePolicy,
	assertNoPanelVolumes,
	assertSharedNamesFree,
	bindCommandToProject,
	composeHostPaths,
	composePolicyProblems,
	sharedNetworkNames,
	type TakenNames,
	untrustedCommandProblem,
} from "./policy";
import { parseCompose } from "./transforms";

const base = "/etc/panara-cloud/compose/shop-abc";
const scope = {
	base,
	relativeTo: [`${base}/code`, `${base}/code/deploy`],
	ownedHosts: ["shop.example.com"],
	appName: "shop-abc",
	fileMounts: [`${base}/files/app.conf`],
};
const problems = (yaml: string) =>
	composePolicyProblems(parseCompose(yaml), scope);

describe("untrusted compose files", () => {
	test("host-level settings are refused", () => {
		const found = problems(`
services:
  a:
    image: alpine
    privileged: true
    pid: host
    network_mode: host
    ipc: "container:other"
    cap_add: [SYS_ADMIN]
    devices: ["/dev/sda:/dev/sda"]
    security_opt: ["seccomp:unconfined"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /:/host
      - ../../../../../etc:/etc-host
      - \${HOME}:/home
      - type: bind
        source: /root
        target: /r
    env_file: /etc/panara-cloud/secrets/env
    build:
      context: /
    labels:
      - "traefik.http.routers.steal.rule=Host(\`panel.example.com\`)"
  b:
    image: alpine
    deploy:
      labels:
        traefik.http.routers.any.rule: "HostRegexp(\`.+\`)"
configs:
  c:
    file: /etc/shadow
volumes:
  v:
    driver: local
    driver_opts: { type: none, o: bind, device: / }
`);
		for (const expected of [
			"services.a.privileged",
			"services.a.pid: host",
			"services.a.network_mode: host",
			"services.a.ipc: container:other",
			"services.a.cap_add: SYS_ADMIN",
			"services.a.devices",
			"services.a.security_opt: seccomp:unconfined",
			'host path "/var/run/docker.sock"',
			'host path "/"',
			'host path "../../../../../etc"',
			'host path "${HOME}"',
			'host path "/root"',
			"services.a.env_file",
			"services.a.build.context",
			"panel.example.com, which is not one of this service's domains",
			"services.b.labels traefik.http.routers.any.rule must match only",
			"configs.c.file",
			"volumes.v.driver_opts",
		]) {
			expect(found.join("\n")).toContain(expected);
		}
	});

	test("ordinary compose files pass", () => {
		expect(
			problems(`
services:
  web:
    build: .
    cap_add: [NET_BIND_SERVICE]
    security_opt: [no-new-privileges:true]
    env_file: [.env]
    network_mode: "service:db"
    volumes:
      - data:/data
      - ./config:/config:ro
      - ../files/app.conf:/etc/app.conf
      - type: tmpfs
        target: /tmp
    labels:
      traefik.http.routers.web.rule: "Host(\`shop.example.com\`) && PathPrefix(\`/api\`)"
  db:
    image: postgres
volumes:
  data: {}
`),
		).toEqual([]);
	});

	test("a network the service creates may not take another project's name or one of Docker's", () => {
		const network = (entry: string) =>
			problems(
				`services:\n  a:\n    image: alpine\n    networks: [n]\nnetworks:\n  n: ${entry}\n`,
			);
		expect(network("{ name: host }")).toEqual([
			'networks.n: name "host" is not this service\'s own network; remove the name or start it with "shop-abc_"',
		]);
		for (const entry of [
			"{ name: other-app-xyz789_backend }",
			"{ name: other-app-xyz789 }",
			"{ name: shop-abcd_n }",
			"{ name: panara-cloud-network }",
			"{ name: bridge, driver: bridge }",
			"{ name: host, external: false }",
		]) {
			expect(network(entry), entry).toHaveLength(1);
		}
		expect(
			problems(
				"services:\n  a:\n    image: alpine\n    networks: [backend]\nnetworks:\n  backend: { name: other-app-xyz789_backend }\n",
			),
		).toEqual([
			'networks.backend: name "other-app-xyz789_backend" is not this service\'s own network; remove the name or start it with "shop-abc_"',
		]);
		for (const entry of [
			"{}",
			"{ driver: bridge }",
			"{ name: shop-abc_n }",
			"{ name: shop-abc }",
			"{ name: panara-cloud-network, external: true }",
			"{ name: shop-abc, external: true }",
		]) {
			expect(network(entry), entry).toEqual([]);
		}
		// As `docker compose config` names the networks nobody named.
		expect(
			composePolicyProblems(
				{
					services: { a: { networks: { default: null, n: null } } },
					networks: {
						default: { name: "shop-abc_default", ipam: {} },
						n: { name: "shop-abc_n", ipam: {} },
					},
				},
				{ ...scope, relativeTo: ["/"] },
			),
		).toEqual([]);
	});

	test("no mount inside a folder a container can write to", () => {
		const volumes = (a: string, b: string, extra = "") =>
			problems(
				`services:\n  a:\n    image: alpine\n    volumes: ${a}\n  b:\n    image: alpine\n    volumes: ${b}\n${extra}`,
			);
		expect(volumes("['./data:/data']", "['./data/x:/m']")).toEqual([
			'services.b.volumes: host path "./data/x" is inside "./data", which services.a.volumes lets a container write to; move it out of that folder or mount that folder read-only',
		]);
		expect(volumes("['./:/w', './data/x:/m:ro']", "[]")).toEqual([
			'services.a.volumes: host path "./data/x" is inside "./", which services.a.volumes lets a container write to; move it out of that folder or mount that folder read-only',
		]);
		expect(
			volumes(
				"[{ type: bind, source: ./data, target: /data }]",
				"[{ type: bind, source: ./data/x, target: /m, read_only: true }]",
			),
		).toHaveLength(1);
		expect(
			volumes(
				"['.:/w']",
				"[]",
				"configs:\n  c: { file: ./conf.ini }\nsecrets:\n  s: { file: ./key }\n",
			).join("\n"),
		).toMatch(
			/configs\.c\.file: host path "\.\/conf\.ini" is inside "\."[\s\S]*secrets\.s\.file: host path "\.\/key" is inside "\."/,
		);
		for (const [a, b] of [
			["['./data:/data:ro']", "['./data/x:/m']"],
			["['./data:/data:z,ro']", "['./data/x:/m']"],
			[
				"[{ type: bind, source: ./data, target: /data, read_only: true }]",
				"['./data/x:/m']",
			],
			["['./data:/data']", "['./database:/m']"],
			["['./data:/data']", "['./data:/m']"],
			["['./data/x:/m']", "['./other:/data']"],
		] as const) {
			expect(volumes(a, b), `${a} ${b}`).toEqual([]);
		}
		// As `docker compose config` prints them: absolute, long syntax.
		expect(
			composePolicyProblems(
				{
					services: {
						a: {
							volumes: [
								{ type: "bind", source: `${base}/code`, target: "/w" },
								{
									type: "bind",
									source: `${base}/code/data/x`,
									target: "/m",
								},
							],
						},
					},
				},
				{ ...scope, relativeTo: ["/"] },
			),
		).toEqual([
			`services.a.volumes: host path "${base}/code/data/x" is inside "${base}/code", which services.a.volumes lets a container write to; move it out of that folder or mount that folder read-only`,
		]);
	});

	test("Docker's own labels can't be forged", () => {
		expect(
			problems(`
services:
  a:
    image: alpine
    labels: { com.docker.swarm.service.name: victim-abc }
    deploy: { labels: [com.docker.stack.namespace=victim] }
`).join("\n"),
		).toMatch(
			/swarm\.service\.name is set by Docker[\s\S]*stack\.namespace is set by Docker/,
		);
	});

	test("no label routes to one of Traefik's own services", () => {
		const labels = (...entries: string[]) =>
			problems(
				`services:\n  a:\n    image: alpine\n    labels:\n${entries.map((entry) => `      - '${entry}'\n`).join("")}`,
			);
		for (const label of [
			"traefik.http.routers.a.service=api@internal",
			"traefik.http.routers.a.service=dashboard@internal",
			"traefik.http.routers.a.service=rest@internal",
			"traefik.http.routers.a.service=ping@internal",
			"traefik.http.routers.a.service=prometheus@internal",
			"traefik.http.routers.a.service=noop@internal",
			"traefik.http.routers.a.service=API@Internal",
			"Traefik.HTTP.Routers.a.Service=api@INTERNAL",
			"traefik.http.routers.a.service=api@internal ",
			"traefik.tcp.routers.a.service=api@internal",
			"traefik.udp.routers.a.service=api@internal",
			"traefik.http.middlewares.a.errors.service=api@internal",
		]) {
			const [key = "", value = ""] = label.split("=");
			expect(
				labels(
					"traefik.enable=true",
					"traefik.http.routers.a.rule=Host(`shop.example.com`)",
					label,
				),
				label,
			).toEqual([
				`services.a.labels ${key} names ${value.trim()}, a service of Traefik itself`,
			]);
		}
		expect(
			problems(
				"services:\n  a:\n    image: alpine\n    deploy:\n      labels:\n        traefik.http.routers.a.service: api@internal\n",
			),
		).toEqual([
			"services.a.labels traefik.http.routers.a.service names api@internal, a service of Traefik itself",
		]);
		expect(() =>
			assertComposePolicy(
				parseCompose(
					"services:\n  a:\n    image: alpine\n    labels:\n      traefik.http.routers.a.service: api@internal\n",
				),
				scope,
			),
		).toThrow(
			"services.a.labels traefik.http.routers.a.service names api@internal, a service of Traefik itself",
		);
		expect(
			labels(
				"traefik.http.routers.a.rule=Host(`shop.example.com`)",
				"traefik.http.routers.a.service=a",
				"traefik.http.routers.a.middlewares=auth@file",
				"traefik.http.services.a.loadbalancer.server.port=80",
				"com.example.contact=ops@internal",
			),
		).toEqual([]);
	});

	test("no label names the panel's via middleware", () => {
		const labels = (...entries: string[]) =>
			problems(
				`services:\n  a:\n    image: alpine\n    labels:\n${entries.map((entry) => `      - "${entry}"\n`).join("")}`,
			);
		for (const label of [
			"traefik.http.routers.a.middlewares=panara-cloud-via@file",
			"traefik.http.routers.a.middlewares=auth, panara-cloud-via@file",
			"traefik.http.routers.a.middlewares=Panara-Cloud-Via@FILE",
			"traefik.http.middlewares.c.chain.middlewares=panara-cloud-via@file",
		]) {
			const [key = ""] = label.split("=");
			expect(
				labels(
					"traefik.enable=true",
					"traefik.http.routers.a.rule=Host(`shop.example.com`)",
					label,
				),
				label,
			).toEqual([
				`services.a.labels ${key} names panara-cloud-via, a middleware only the panel's own routes use`,
			]);
		}
		expect(
			labels(
				"traefik.http.routers.a.rule=Host(`shop.example.com`)",
				"traefik.http.routers.a.middlewares=panara-cloud-strip-internal@file",
			),
		).toEqual([]);
	});

	test("Traefik rules may only narrow the service's own hosts", () => {
		const rule = (value: string) =>
			problems(
				`services:\n  a:\n    image: alpine\n    labels:\n      traefik.http.routers.a.rule: "${value}"\n`,
			);
		for (const value of [
			"Host(`shop.example.com`) || PathPrefix(`/`)",
			"!Host(`shop.example.com`)",
			"PathPrefix(`/`) || Host(`shop.example.com`)",
			"Host(`shop.example.com`) && PathPrefix(`/`) || Host(`panel.example.com`)",
			"(Host(`shop.example.com`) || PathPrefix(`/`))",
			"HostSNI(`*`)",
			"Host(`shop.example.com`) && (PathPrefix(`/`)",
		]) {
			expect(rule(value), value).not.toEqual([]);
		}
		for (const value of [
			"Host(`shop.example.com`)",
			"Host(`shop.example.com`) && PathPrefix(`/api`)",
			"Host(`shop.example.com`) && (PathPrefix(`/a`) || PathPrefix(`/b`))",
			"Host(`shop.example.com`) || Host(`SHOP.example.com`) && Path(`/x`)",
		]) {
			expect(rule(value), value).toEqual([]);
		}
	});

	test("reserved and foreign volumes, networks and ports are refused", () => {
		const found = problems(`
services:
  a:
    image: alpine
    volumes: ["d:/data", "o:/other"]
    ports: ["80:80", "127.0.0.1:443:443/udp", { target: 1, published: "3210" }, "8000-8080:9000"]
    networks: [internal]
volumes:
  d: { external: true, name: panara-cloud-convex-data }
  o: { name: other-app_data }
networks:
  internal: { external: true, name: panara-cloud-internal }
`).join("\n");
		for (const expected of [
			"volumes.d: external volumes",
			'name "panara-cloud-convex-data" belongs to another service',
			'name "other-app_data" belongs to another service',
			"ports: 80 is reserved",
			"ports: 443 is reserved",
			"ports: 3210 is reserved",
			'external network "panara-cloud-internal"',
		]) {
			expect(found).toContain(expected);
		}
		expect(
			problems(`
services:
  a:
    image: alpine
    ports: ["8080:80"]
    networks: [panara-cloud-network]
volumes:
  d: { name: shop-abc_d }
networks:
  panara-cloud-network: { external: true }
`),
		).toEqual([]);
	});

	test("a panel network attached to the service is the one external network it may join", () => {
		const file = parseCompose(`
services:
  a:
    image: alpine
    networks: [shop-abc, tenant-extra, other]
networks:
  shop-abc: { external: true }
  tenant-extra: { external: true }
  other: { external: true }
`);
		expect(
			composePolicyProblems(file, {
				...scope,
				appName: "shop-abc",
				attachedNetworks: ["tenant-extra"],
			}),
		).toEqual(['networks.other: external network "other"']);
	});

	const hostName = (name: string, network = "panara-cloud-network") =>
		`the name "${name}" is a host name and not one of this service's domains; a container may not answer to it on ${network}, which other projects share. Use a name without a dot, or add it as a domain of this service`;

	test("a service cannot answer to one of the panel's names on the network", () => {
		const found = problems(`
services:
  panara-cloud-convex:
    image: alpine
  a:
    image: alpine
    container_name: panara-cloud-web
    hostname: Panara_Cloud-agent
    networks:
      panara-cloud-network:
        aliases: [api, panara-cloud-convex]
networks:
  panara-cloud-network: { external: true }
`);
		expect(found).toEqual([
			'services.panara-cloud-convex: the name "panara-cloud-convex" is reserved for Panara Cloud',
			'services.a.container_name: the name "panara-cloud-web" is reserved for Panara Cloud',
			'services.a.hostname: the name "Panara_Cloud-agent" is reserved for Panara Cloud',
			'services.a.networks.panara-cloud-network.aliases: the name "panara-cloud-convex" is reserved for Panara Cloud',
		]);
		expect(
			problems(`
services:
  convex:
    image: alpine
    container_name: shop-convex
    hostname: convex
    networks:
      default:
        aliases: [api]
`),
		).toEqual([]);
	});

	test("the names the panel's containers are defined with are all refused, each of the four ways", () => {
		// What an install from the script sets, and one with services named
		// by hand.
		const installed = panelNetworkNames({
			PANARA_CLOUD_IMAGES:
				"panara-cloud-web=ghcr.io/acme/panara-cloud-web,panara-cloud-agent=ghcr.io/acme/panara-cloud-agent",
			PANARA_CLOUD_CONVEX_UPSTREAM: "http://panara-cloud-convex:3210",
			PANARA_CLOUD_LIVE_UPSTREAM: "http://panara-cloud-agent:7100",
		});
		expect(installed).toEqual(
			expect.arrayContaining([
				TRAEFIK_CONTAINER,
				MONITORING_SERVICE,
				VECTOR_SERVICE_NAME,
				CADVISOR_SERVICE_NAME,
				"panara-cloud-convex",
				"panara-cloud-web",
				"panara-cloud-agent",
			]),
		);
		const byHand = panelNetworkNames({
			PANARA_CLOUD_IMAGES: "panel=ghcr.io/acme/web,worker=ghcr.io/acme/agent",
			PANARA_CLOUD_CONVEX_SERVICE: "backend",
			PANARA_CLOUD_CONVEX_SITE_UPSTREAM: "http://Backend-Site:3211",
		});
		expect(byHand).toEqual(
			expect.arrayContaining(["panel", "worker", "backend", "backend-site"]),
		);
		const names = [...installed, ...byHand];
		const refused = (name: string) =>
			`the name "${name}" is reserved for Panara Cloud`;
		for (const name of names) {
			const spoken = name.toUpperCase();
			const on = (service: object, key = "a") =>
				composePolicyProblems(
					{
						services: {
							[key]: {
								image: "alpine",
								networks: { "panara-cloud-network": null },
								...service,
							},
						},
					},
					{ ...scope, panelNames: names },
				);
			expect(on({}, spoken), name).toEqual([
				`services.${spoken}: ${refused(spoken)}`,
			]);
			expect(on({ container_name: spoken }), name).toEqual([
				`services.a.container_name: ${refused(spoken)}`,
			]);
			expect(on({ hostname: spoken }), name).toEqual([
				`services.a.hostname: ${refused(spoken)}`,
			]);
			expect(
				on({ networks: { "panara-cloud-network": { aliases: [spoken] } } }),
				name,
			).toEqual([
				`services.a.networks.panara-cloud-network.aliases: ${refused(spoken)}`,
			]);
		}
		// A name the environment gives a panel service is the panel's on the
		// shared network only: inside a stack it is the stack's own business.
		expect(
			composePolicyProblems(
				{ services: { backend: { image: "alpine", hostname: "panel" } } },
				{ ...scope, panelNames: names },
			),
		).toEqual([]);
	});

	test("a dotted name on the shared network is refused unless it is one of the service's domains", () => {
		expect(
			problems(`
services:
  a:
    image: alpine
    networks:
      default:
        aliases: [api.example.org]
      panara-cloud-network:
        aliases: [api.example.org, Shop.Example.com, queue]
  b:
    image: alpine
    container_name: registry.example.org
    hostname: node1.example.org
    networks: [panara-cloud-network]
  c.internal:
    image: alpine
    networks:
      shared: {}
  d:
    image: alpine
    hostname: shop.example.com
    networks: [default, panara-cloud-network]
networks:
  shared: { external: true, name: panara-cloud-network }
`),
		).toEqual([
			`services.a.networks.panara-cloud-network.aliases: ${hostName("api.example.org")}`,
			`services.b.container_name: ${hostName("registry.example.org")}`,
			`services.b.hostname: ${hostName("node1.example.org")}`,
			`services.c.internal: ${hostName("c.internal", "shared")}`,
		]);
		// As docker compose config writes the file the agent checks last.
		expect(
			composePolicyProblems(
				{
					name: "shop-abc",
					services: {
						web: {
							image: "alpine",
							hostname: "api.example.org",
							networks: {
								default: null,
								"panara-cloud-network": { aliases: ["shop.example.com"] },
							},
						},
					},
					networks: {
						default: { name: "shop-abc_default", ipam: {} },
						"panara-cloud-network": {
							name: "panara-cloud-network",
							ipam: {},
							external: true,
						},
					},
				},
				scope,
			),
		).toEqual([`services.web.hostname: ${hostName("api.example.org")}`]);
	});

	test("names that collide with nothing pass, on the shared network and off it", () => {
		expect(
			problems(`
services:
  rabbitmq:
    image: rabbitmq:4
    hostname: rabbitmq
    container_name: broker
    networks:
      panara-cloud-network:
        aliases: [queue, "amqp-\${COLOR}"]
  b:
    image: alpine
    container_name: \${PREFIX}-worker
    networks: [panara-cloud-network]
  c:
    image: alpine
    container_name: worker
    hostname: worker.internal
    networks:
      back:
        aliases: [queue, api.example.org]
  d:
    image: alpine
    hostname: postgres.internal
  e:
    image: alpine
    hostname: gateway.internal
    networks:
      shop-abc:
        aliases: [gateway.internal]
networks:
  back: {}
  shop-abc: { external: true }
  panara-cloud-network: { external: true }
`),
		).toEqual([]);
	});

	const sharedNames = (yaml: string) =>
		sharedNetworkNames(parseCompose(yaml), "shop-abc").map(
			({ where, name }) => `${where}=${name}`,
		);

	test("every name a container answers to on a shared network is listed, and no other", () => {
		expect(
			sharedNames(`
services:
  app:
    image: alpine
    container_name: front
    hostname: Front-1
    networks:
      default:
        aliases: [inner]
      panara-cloud-network:
        aliases: [www, "\${COLOR}"]
  db:
    image: postgres:17
    hostname: db-main
  cache:
    image: redis:8
    networks: [edge]
  solo:
    image: alpine
    hostname: solo-host
    networks: [shop-abc, back]
networks:
  back: {}
  edge: { external: true, name: some-org-network }
  shop-abc: { external: true }
  panara-cloud-network: { external: true }
`),
		).toEqual([
			"services.app=app",
			"services.app.container_name=front",
			"services.app.hostname=Front-1",
			"services.app.networks.panara-cloud-network.aliases=www",
			"services.cache=cache",
		]);
	});

	const taken =
		(held: string[]): TakenNames =>
		async (names) =>
			names.filter((name) => held.includes(name.toLowerCase()));
	const check = (yaml: string, held: string[]) =>
		assertSharedNamesFree(parseCompose(yaml), "shop-abc", taken(held)).then(
			() => [],
			(error: Error) => error.message.split("\n- ").slice(1),
		);
	const anothers = (name: string, remedy: string) =>
		`the name "${name}" belongs to another service on this server, and panara-cloud-network is shared with other projects; ${remedy}`;
	const RENAME =
		'rename the service, or keep it off panara-cloud-network by turning on "Isolated network" and not listing panara-cloud-network in its networks';
	const OTHER_NAME = "use a name no other service has";

	test("another service's app name is refused as a service key, container_name, hostname and alias", async () => {
		// "billing-api-x7k2q9" stands for another project's application.
		const held = ["billing-api-x7k2q9"];
		expect(
			await check(
				`
services:
  billing-api-x7k2q9:
    image: alpine
    networks: [panara-cloud-network]
  a:
    image: alpine
    container_name: billing-api-x7k2q9
    networks: [panara-cloud-network]
  b:
    image: alpine
    hostname: Billing-API-x7k2q9
    networks: [default, panara-cloud-network]
  c:
    image: alpine
    networks:
      default:
        aliases: [billing-api-x7k2q9]
      shared:
        aliases: [billing-api-x7k2q9, shop-abc-api]
  d:
    image: alpine
    hostname: billing-api-x7k2q9
networks:
  shared: { external: true, name: panara-cloud-network }
`,
				held,
			),
		).toEqual([
			`services.billing-api-x7k2q9: ${anothers("billing-api-x7k2q9", RENAME)}`,
			`services.a.container_name: ${anothers("billing-api-x7k2q9", OTHER_NAME)}`,
			`services.b.hostname: ${anothers("Billing-API-x7k2q9", OTHER_NAME)}`,
			`services.c.networks.shared.aliases: the name "billing-api-x7k2q9" belongs to another service on this server, and shared is shared with other projects; ${OTHER_NAME}`,
		]);
	});

	test("hostname: rabbitmq and an app + db stack pass when nobody else holds the names", async () => {
		const rabbitmq = `
services:
  rabbitmq:
    image: rabbitmq:4.1-management
    hostname: rabbitmq
    networks: [panara-cloud-network, default]
`;
		const stack = `
services:
  app:
    image: ghcr.io/acme/shop:1
    depends_on: [db]
    networks: [panara-cloud-network, default]
  db:
    image: postgres:17
`;
		// Other services exist; none of them is called by these names.
		const held = ["billing-api-x7k2q9"];
		expect(problems(rabbitmq)).toEqual([]);
		expect(await check(rabbitmq, held)).toEqual([]);
		expect(problems(stack)).toEqual([]);
		expect(await check(stack, held)).toEqual([]);
		const asked: string[][] = [];
		await assertSharedNamesFree(
			parseCompose(stack),
			"shop-abc",
			async (names) => {
				asked.push(names);
				return [];
			},
		);
		// `db` is not on the shared network: nobody else can be sent its traffic.
		expect(asked).toEqual([["app"]]);
	});

	test("a service key another stack on the server holds is refused on the shared network, and asked about nowhere else", async () => {
		// The backend reports `db` as held: another stack has a service called db.
		const held = ["db"];
		expect(
			await check(
				`
services:
  db:
    image: postgres:17
    networks: [panara-cloud-network, default]
`,
				held,
			),
		).toEqual([`services.db: ${anothers("db", RENAME)}`]);
		// On the stack's own isolated network the key reaches nobody else.
		const asked: string[][] = [];
		await assertSharedNamesFree(
			parseCompose(`
services:
  db:
    image: postgres:17
    networks: [shop-abc]
networks:
  shop-abc: { name: shop-abc, external: true }
`),
			"shop-abc",
			async (names) => {
				asked.push(names);
				return names;
			},
		);
		expect(asked).toEqual([]);
	});

	test("a file with names on the shared network is refused when the backend cannot be asked", async () => {
		const spec = parseCompose(
			"services:\n  app:\n    image: alpine\n    networks: [panara-cloud-network]\n",
		);
		await expect(
			assertSharedNamesFree(spec, "shop-abc", undefined),
		).rejects.toThrow(/Could not check the names/);
		await expect(
			assertSharedNamesFree(
				parseCompose("services:\n  app:\n    image: alpine\n"),
				"shop-abc",
				undefined,
			),
		).resolves.toBeUndefined();
	});

	test("an ordinary stack given a domain still deploys", () => {
		const spec = parseCompose(`
services:
  app:
    image: ghcr.io/acme/shop:1
    environment:
      DATABASE_URL: postgres://shop@db:5432/shop
    depends_on: [db]
  db:
    image: postgres:17
    volumes: [data:/var/lib/postgresql/data]
  redis:
    image: redis:8
volumes:
  data: {}
`);
		addDomainsToCompose(spec, {
			appName: "shop-abc",
			composeType: "docker-compose",
			domains: [
				{
					id: "d1",
					host: "shop.example.com",
					path: "/",
					port: 3000,
					https: true,
					certificateType: "letsencrypt",
					internalPath: "/",
					stripPath: false,
					middlewares: [],
					enabled: true,
					serviceName: "app",
				},
			],
		});
		expect(spec.services?.app?.networks).toEqual([
			"panara-cloud-network",
			"default",
		]);
		expect(spec.networks).toEqual({
			"panara-cloud-network": { external: true },
		});
		expect(composePolicyProblems(spec, scope)).toEqual([]);
	});

	test("canonical values from docker compose config are caught", () => {
		const found = problems(`
services:
  a:
    image: alpine
    privileged: "yes"
    network_mode: "host "
    runtime: runc-unsafe
    use_api_socket: true
    build: { context: ., ssh: [default], network: host }
    post_start: [{ command: id, privileged: true }]
    volumes:
      - { type: bind, source: ${base}/files, target: /f }
      - { type: bind, source: ${base}, target: /b }
models: { m: {} }
`).join("\n");
		for (const expected of [
			"services.a.privileged",
			"services.a.network_mode",
			"services.a.runtime",
			"services.a.use_api_socket",
			"services.a.build.ssh",
			"services.a.build.network",
			"lifecycle hook privileged",
			`host path "${base}/files"`,
			`host path "${base}"`,
			"models (top-level)",
		]) {
			expect(found).toContain(expected);
		}
	});

	test("bind sources are judged by their real path on the host", () => {
		const spec = parseCompose(
			"services:\n  a:\n    image: alpine\n    volumes: ['./data/link:/h']\n",
		);
		const path = `${base}/code/data/link`;
		expect(composeHostPaths(spec, scope)).toContain(path);
		expect(composePolicyProblems(spec, scope)).toEqual([]);
		expect(
			composePolicyProblems(spec, {
				...scope,
				realPaths: new Map([[path, "/"]]),
			}),
		).not.toEqual([]);
	});

	test("a log driver that leaves the container's own log files is refused, with its options", () => {
		expect(
			problems(`
x-logs: &logs
  driver: gelf
  options: {gelf-address: "udp://10.0.0.5:12201"}
x-common: &common
  logging:
    driver: journald
services:
  a:
    image: alpine
    logging:
      driver: syslog
      options:
        syslog-address: "tcp://127.0.0.1:514"
  b:
    image: alpine
    logging:
      driver: json-file
      options: {mode: non-blocking, max-buffer-size: 4g}
  c:
    image: alpine
    logging: *logs
  d:
    <<: *common
    image: alpine
  e:
    image: alpine
    logging:
      options: {max-buffer-size: 1g, tag: "{{.Name}}"}
  f:
    image: alpine
    logging: {driver: "\${LOG_DRIVER}"}
  g:
    image: alpine
    logging: [syslog]
  h:
    image: alpine
    logging: {driver: local, options: [max-size=1m]}
`),
		).toEqual([
			"services.a.logging: log driver syslog",
			"services.a.logging: log driver option syslog-address",
			"services.b.logging: log driver option max-buffer-size above 64m",
			"services.c.logging: log driver gelf",
			"services.c.logging: log driver option gelf-address",
			"services.d.logging: log driver journald",
			"services.e.logging: log driver option max-buffer-size above 64m",
			"services.e.logging: log driver option tag",
			"services.f.logging: log driver ${LOG_DRIVER}",
			"services.g.logging: not a mapping",
			"services.h.logging: options are not a mapping",
		]);
		expect(() =>
			assertComposePolicy(
				parseCompose(
					"services:\n  a:\n    image: alpine\n    logging: {driver: syslog}\n",
				),
				scope,
			),
		).toThrow(
			"These compose settings reach the host and is only available to the instance administrator on the panel's organization:\n- services.a.logging: log driver syslog",
		);
	});

	test("the default log driver and the ones a Swarm service may use pass", () => {
		expect(
			problems(`
x-logging: &logging
  driver: json-file
  options: {max-size: 10m, max-file: "3"}
services:
  a:
    image: alpine
  b:
    image: alpine
    logging: *logging
  c:
    image: alpine
    logging:
      driver: local
      options: {max-size: 10m, max-file: 3, compress: true}
  d:
    image: alpine
    logging: {driver: none}
  e:
    image: alpine
    logging:
      options: {max-size: 50m, mode: non-blocking, max-buffer-size: 64m}
  f:
    image: alpine
    logging: {}
  g:
    image: alpine
    logging:
  h:
    <<: {logging: *logging}
    image: alpine
`),
		).toEqual([]);
	});

	test("a build's Dockerfile must be inside the service's directory", () => {
		const build = (entry: string) =>
			problems(`services:\n  a:\n    build: ${entry}\n`);
		expect(
			build("{ context: ., dockerfile: ../../other-app/code/.env }"),
		).toEqual([
			'services.a.build.dockerfile: host path "../../other-app/code/.env" is outside the service\'s directory',
		]);
		for (const entry of [
			"{ context: ., dockerfile: /etc/shadow }",
			"{ context: ./api, dockerfile: ../../../other-app/code/.env }",
			"{ dockerfile: ../../../../root/.ssh/id_ed25519 }",
			"{ context: ., dockerfile: ../../files/other.conf }",
			// Docker reads an absolute one from the host even when the context
			// is a repository it fetches.
			"{ context: 'https://example.com/app.git', dockerfile: /etc/shadow }",
			"{ context: 'https://example.com/app.tar.gz', dockerfile: ../../../../etc/shadow }",
		]) {
			expect(build(entry).join("\n"), entry).toContain(
				"services.a.build.dockerfile",
			);
		}
		// As `docker compose config` prints it: an absolute context, the
		// Dockerfile still relative to it.
		const resolved = (dockerfile: string) =>
			composePolicyProblems(
				{
					services: {
						a: { build: { context: `${base}/code`, dockerfile } },
					},
				},
				{ ...scope, relativeTo: ["/"] },
			);
		expect(resolved("../../other-app/code/.env")).toEqual([
			`services.a.build.dockerfile: host path "${base.replace("shop-abc", "other-app")}/code/.env" is outside the service's directory`,
		]);
		expect(resolved("docker/Dockerfile")).toEqual([]);
	});

	test("a Dockerfile behind a symlinked folder is judged by its real path", () => {
		const spec = parseCompose(
			"services:\n  a:\n    build: { context: ., dockerfile: docker/Dockerfile }\n",
		);
		const path = `${base}/code/docker/Dockerfile`;
		expect(composeHostPaths(spec, scope)).toContain(path);
		expect(composePolicyProblems(spec, scope)).toEqual([]);
		expect(
			composePolicyProblems(spec, {
				...scope,
				realPaths: new Map([[path, "/root/.ssh/id_ed25519"]]),
			}),
		).toEqual([
			'services.a.build.dockerfile: host path "docker/Dockerfile" is outside the service\'s directory',
		]);
	});

	test("a path written like a URL is still a path, unless Docker fetches it", () => {
		const context = (value: string) =>
			problems(`services:\n  a:\n    build: { context: '${value}' }\n`);
		expect(context("xx://../../../other-app/code")).toEqual([
			'services.a.build.context: host path "xx://../../../other-app/code" is outside the service\'s directory',
		]);
		for (const value of [
			"git@../../../../other-app/code",
			"oci-layout://../../../other-app/code",
			"HTTPS://../../../other-app/code",
			"git://%zz/../../../../other-app/code",
			"https://../../../../other-app/code",
		]) {
			expect(context(value).join("\n"), value).toContain(
				"services.a.build.context",
			);
		}
		expect(
			problems(`
include:
  - xx://../../../other-app/code/docker-compose.yml
  - path: xx://../../../other-app/code/docker-compose.yml
services:
  a:
    extends: { file: "xx://../../../other-app/code/docker-compose.yml", service: db }
    build:
      context: .
      additional_contexts:
        other: git@../../../../other-app/code
`),
		).toEqual([
			'services.a.build.additional_contexts: host path "git@../../../../other-app/code" is outside the service\'s directory',
			'services.a.extends.file: host path "xx://../../../other-app/code/docker-compose.yml" is outside the service\'s directory',
			'include: host path "xx://../../../other-app/code/docker-compose.yml" is outside the service\'s directory',
			'include: host path "xx://../../../other-app/code/docker-compose.yml" is outside the service\'s directory',
		]);
		// `docker compose config` leaves these as written; Docker then reads
		// them as paths in the folder it runs in.
		const resolved = (value: string) =>
			composePolicyProblems(
				{ services: { a: { build: { context: value } } } },
				{ ...scope, relativeTo: ["/"] },
			);
		expect(resolved("xx://sub")).toHaveLength(1);
		expect(resolved("git@../../../../other-app/code")).toHaveLength(1);
		expect(resolved("https://example.com/shop/api.git#main:docker")).toEqual(
			[],
		);
		expect(resolved("http://example.com/context.tar.gz")).toEqual([]);
	});

	test("a build keeps its cache out of the host's folders", () => {
		const build = (entry: string) =>
			problems(
				`services:\n  a:\n    build:\n      context: .\n      ${entry}\n`,
			);
		expect(build('cache_to: ["type=local,dest=/etc/cron.d"]')).toEqual([
			"services.a.build.cache_to: type=local,dest=/etc/cron.d keeps the build cache in a folder on the host",
		]);
		for (const entry of [
			'cache_from: ["type=local,src=/etc/panara-cloud/compose/other-app/code/.cache"]',
			'cache_from: ["src=../../other-app/code/.cache,type=local"]',
			'cache_to: ["type=local,dest=.cache,mode=max"]',
			'cache_to: "type=local,dest=/srv/cache"',
			`cache_to: ['"type=local","dest=/srv/cache"']`,
			'cache_to: ["TYPE=local,dest=/srv/cache"]',
			'cache_from: ["app:cache", "type=local,src=/srv/cache"]',
		]) {
			expect(build(entry), entry).toHaveLength(1);
		}
		for (const entry of [
			'cache_from: ["registry.example.com/shop/web:cache"]',
			'cache_from: ["type=registry,ref=registry.example.com/local/web:cache"]',
			'cache_to: ["type=inline"]',
			'cache_to: ["type=registry,ref=registry.example.com/shop/web:cache,mode=max"]',
		]) {
			expect(build(entry), entry).toEqual([]);
		}
	});

	test("a build cannot take a folder on the host as an image layout", () => {
		const extra = (entry: string) =>
			problems(
				`services:\n  a:\n    build:\n      context: .\n      additional_contexts: ${entry}\n`,
			);
		const layout =
			"oci-layout:///var/lib/containerd/io.containerd.content.v1.content";
		for (const entry of [`{ base: "${layout}" }`, `["base=${layout}"]`]) {
			expect(extra(entry), entry).toEqual([
				`services.a.build.additional_contexts: ${layout} reads an image from a folder on the host`,
			]);
		}
		expect(
			extra(`{ base: "oci-layout://${base}/code/layout@sha256:abc" }`),
		).toHaveLength(1);
		expect(extra('{ base: "docker-image://node:22-alpine" }')).toEqual([]);
	});

	test("devices reserved under deploy.resources are refused like devices and gpus", () => {
		const reserved = (devices: string) =>
			problems(
				`services:\n  a:\n    image: alpine\n    deploy:\n      resources:\n        reservations:\n          devices: ${devices}\n`,
			);
		expect(
			reserved("[{ driver: nvidia, count: all, capabilities: [gpu] }]"),
		).toEqual(["services.a.deploy.resources.reservations.devices"]);
		expect(
			reserved(
				'[{ driver: cdi, device_ids: ["vendor.example/class=dev"], capabilities: [x] }]',
			),
		).toEqual(["services.a.deploy.resources.reservations.devices"]);
		expect(reserved("[]")).toEqual([]);
		expect(
			problems(
				"services:\n  a:\n    image: alpine\n    deploy:\n      resources:\n        reservations: { cpus: '0.5', memory: 64M }\n",
			),
		).toEqual([]);
	});

	test("a container cannot put itself beyond the host's out-of-memory killer", () => {
		const oom = (value: string) =>
			problems(
				`services:\n  a:\n    image: alpine\n    oom_score_adj: ${value}\n`,
			);
		expect(oom("-1000")).toEqual([
			"services.a.oom_score_adj: -1000 (below 0 shields the container from the host's out-of-memory killer)",
		]);
		for (const value of ["-1", '"-500"', "-0.5", '"lowest"']) {
			expect(oom(value), value).toHaveLength(1);
		}
		for (const value of ["0", "500", "1000", '"200"']) {
			expect(oom(value), value).toEqual([]);
		}
	});

	test("no real-time scheduling priority, for a container or a build", () => {
		const refused =
			"ulimits.rtprio lets a process take real-time priority over everything else on the server";
		const service = (ulimits: string) =>
			problems(`services:\n  a:\n    image: alpine\n    ulimits: ${ulimits}\n`);
		expect(service("{ rtprio: 99 }")).toEqual([`services.a.${refused}`]);
		for (const ulimits of [
			"{ rtprio: { soft: 0, hard: 99 } }",
			"{ rtprio: { soft: 1, hard: 1 } }",
			'{ rtprio: "50" }',
			"{ rtprio: -1 }",
			"{ nofile: 1024, rtprio: 1 }",
		]) {
			expect(service(ulimits), ulimits).toEqual([`services.a.${refused}`]);
		}
		expect(
			problems(
				"services:\n  a:\n    build: { context: ., ulimits: { rtprio: 99 } }\n",
			),
		).toEqual([`services.a.build.${refused}`]);
		for (const ulimits of [
			"{ rtprio: 0 }",
			"{ rtprio: { soft: 0, hard: 0 } }",
			"{ nofile: { soft: 1024, hard: 65536 }, nproc: 512, memlock: -1 }",
		]) {
			expect(service(ulimits), ulimits).toEqual([]);
		}
	});

	test("a volume's driver options mount only a network share or memory", () => {
		const volume = (opts: string) =>
			problems(
				`services:\n  a:\n    image: alpine\n    volumes: ["v:/v"]\nvolumes:\n  v:\n    driver_opts: ${opts}\n`,
			);
		expect(
			volume(
				'{ type: overlay, device: overlay, o: "lowerdir=/etc/panara-cloud/compose/other-app/code,upperdir=/root,workdir=/tmp/w" }',
			),
		).toEqual([
			"volumes.v.driver_opts.type: overlay (only nfs, nfs4 and tmpfs volumes are available here)",
		]);
		for (const opts of [
			'{ type: overlay, device: overlay, o: "lowerdir=/etc:/root" }',
			"{ type: proc, device: proc }",
			"{ type: sysfs, device: sysfs }",
			"{ type: cgroup2, device: cgroup2 }",
			"{ type: devtmpfs, device: devtmpfs }",
			"{ type: binfmt_misc, device: binfmt_misc }",
			"{ type: NFS, o: addr=10.0.0.9, device: ':/exports' }",
		]) {
			expect(volume(opts).join("\n"), opts).toContain(
				"volumes.v.driver_opts.type",
			);
		}
		for (const opts of [
			'{ type: tmpfs, device: tmpfs, o: "size=100m,uid=1000" }',
			'{ type: nfs, o: "addr=10.0.0.9,rw,nfsvers=4", device: ":/exports/uploads" }',
			'{ type: nfs4, o: "addr=10.0.0.9,rw", device: ":/exports/uploads" }',
			"{}",
		]) {
			expect(volume(opts), opts).toEqual([]);
		}
	});

	test("ordinary resource limits and builds pass", () => {
		expect(
			problems(`
services:
  web:
    build:
      context: .
      dockerfile: docker/Dockerfile
      args:
        NODE_ENV: production
        BUILDKIT_INLINE_CACHE: "1"
      target: runtime
      cache_from:
        - registry.example.com/shop/web:cache
        - type=registry,ref=registry.example.com/shop/web:buildcache
      additional_contexts:
        shared: ./shared
        base: docker-image://node:22-alpine
      extra_hosts: ["registry.internal:10.0.0.5"]
      shm_size: 256m
    mem_limit: 512m
    memswap_limit: 1g
    mem_swappiness: 10
    mem_reservation: 256m
    cpus: "1.5"
    cpu_shares: 512
    pids_limit: 200
    shm_size: 64m
    oom_score_adj: 500
    ulimits:
      nofile: { soft: 65536, hard: 65536 }
      nproc: 4096
      rtprio: 0
    tmpfs: ["/run:size=64m"]
    deploy:
      resources:
        limits: { cpus: "1.5", memory: 512M, pids: 200 }
        reservations: { cpus: "0.25", memory: 128M }
    volumes:
      - cache:/cache
      - uploads:/uploads
      - { type: tmpfs, target: /scratch, tmpfs: { size: 104857600 } }
  api:
    build: { context: 'https://example.com/shop/api.git#main', dockerfile: docker/Dockerfile }
  worker:
    build: ./worker
    image: registry.example.com/shop/worker
volumes:
  cache:
    driver_opts: { type: tmpfs, device: tmpfs, o: "size=100m,uid=1000" }
  uploads:
    driver: local
    driver_opts: { type: nfs, o: "addr=10.0.0.9,rw,nfsvers=4", device: ":/exports/uploads" }
`),
		).toEqual([]);
	});

	test("the error names every refused setting", () => {
		expect(() =>
			assertComposePolicy(
				parseCompose("services:\n  a:\n    privileged: true\n"),
				scope,
			),
		).toThrow(/instance administrator[\s\S]*services\.a\.privileged/);
	});
});

describe("untrusted custom commands", () => {
	test("only docker compose on the service's own files", () => {
		for (const command of [
			"run --privileged -v /:/h alpine",
			"compose up -d && docker run --privileged alpine",
			"compose run -v /:/h web",
			"compose -f /etc/x.yml up",
			"compose --project-directory / up",
			"compose cp web:/x .",
			"compose --env-file ../../../../etc/panara-cloud/secrets/env up",
			"stack deploy -c /etc/x.yml app",
		]) {
			expect(() => assertCommandPolicy(command), command).toThrow();
		}
		for (const command of [
			"compose -p shop -f docker-compose.yml up -d --build",
			"compose up -d && docker compose logs",
			"compose --profile web up -d",
			"stack deploy -c docker-compose.yml shop --prune",
		]) {
			expect(() => assertCommandPolicy(command), command).not.toThrow();
		}
	});

	const check = (command: string) =>
		assertCommandPolicy(sanitizeCommand(command));

	test("after the subcommand, only the flags it is allowed to take", () => {
		for (const command of [
			"docker compose config -o/srv/scratch/out.yml",
			"docker compose config -o out.yml",
			"docker compose config --output out.yml",
			"docker compose config --output=out.yml",
			"docker compose build --ssh default",
			"docker compose build --ssh=k=dummy_key",
			"docker compose build --push",
			"docker compose build --builder other",
			"docker compose up -d --watch",
			"docker compose up -dw",
			"docker compose up -d --project-name other",
			"docker compose up -d -p other",
			"docker compose up -d -f other.yml",
			"docker compose up -d --env-file other.env",
			"docker compose logs -f",
			"docker compose pause --all",
			"docker compose up -d && docker compose config -o/srv/scratch/out.yml",
		]) {
			expect(() => check(command), command).toThrow(/does not accept/);
		}
		expect(() => check("docker compose config -o/srv/scratch/out.yml")).toThrow(
			'"docker compose config" does not accept -o/srv/scratch/out.yml in a custom command. Use only these flags, each written on its own: --environment, --format,',
		);
		expect(() => check("docker compose unpause -q")).toThrow(
			'"docker compose unpause" does not accept -q in a custom command. Remove its flags.',
		);
		for (const command of [
			"docker compose up -d --build --remove-orphans --pull always",
			"docker compose up -d --force-recreate --no-deps web api",
			"docker compose up -d --scale web=3 --wait --wait-timeout 60 -t 30",
			"docker compose build --no-cache --build-arg VERSION=1.2.3 --build-arg URL=https://example.com/x web",
			"docker compose pull --ignore-buildable && docker compose up -d --no-build",
			"docker compose down --remove-orphans --volumes && docker compose up -d",
			'docker compose "up" "-d"',
			"docker compose logs --follow --tail=100 web",
		]) {
			expect(() => check(command), command).not.toThrow();
		}
	});

	test("no word that bash would rewrite before docker reads it", () => {
		for (const command of [
			"docker compose config --output '/srv/scratch/out.yml'",
			"docker compose config --output='/srv/scratch/out.yml'",
			"docker compose config -o'..'/'..'/out.yml",
			"docker compose build --ssh k='/srv/scratch/dummy_key'",
			"docker compose up -d '--watch'",
			'docker compose up -d --w"atc"h',
			"docker compose up -d *",
			"docker compose up -d web?",
			"docker compose up -d [a-z]",
			"docker compose up -d ~",
			"docker compose up -d #web",
			'docker compose --profile "*" up -d',
		]) {
			expect(() => check(command), command).toThrow(
				/may only contain letters, digits/,
			);
		}
		expect(() => check("docker compose up -d 'web'")).toThrow(
			"The compose command may only contain letters, digits and _ . , : = / @ + - (got 'web'). Remove quotes, wildcards and other special characters.",
		);
		for (const command of [
			"docker compose build --ssh=k=/srv/scratch/dummy_key",
			"docker compose build --build-arg KEY=id=/srv/scratch/dummy_key",
			"docker compose build --build-arg ../x=1",
		]) {
			expect(() => check(command), command).toThrow(
				/only use paths inside the service's directory/,
			);
		}
	});

	test("binding a command to the project checks it first", () => {
		expect(() =>
			bindCommandToProject(
				"compose config -o/srv/scratch/out.yml",
				"shop-abc",
				"/etc/panara-cloud/compose-state/shop-abc/compose.json",
			),
		).toThrow(/does not accept -o\/srv\/scratch\/out.yml/);
		expect(
			bindCommandToProject(
				"compose --profile web up -d --build",
				"shop-abc",
				"/etc/panara-cloud/compose-state/shop-abc/compose.json",
			),
		).toBe(
			"compose -p shop-abc -f /etc/panara-cloud/compose-state/shop-abc/compose.json --profile web up -d --build",
		);
	});
});

describe("what an untrusted deploy refuses of a command is one definition, shared with the backend", () => {
	const bind = (command: string) =>
		bindCommandToProject(
			sanitizeCommand(command),
			"shop-abc",
			"/etc/panara-cloud/compose-state/shop-abc/compose.json",
		);

	test("binding refuses exactly what untrustedCommandProblem names", () => {
		for (const [command, problem] of [
			[
				"docker compose -p shop -f docker-compose.yml up -d --build",
				"The compose command flag -p is only available to the instance administrator on the panel's organization",
			],
			[
				"docker compose up -d && docker compose --env-file=other.env up -d",
				"The compose command flag --env-file is only available to the instance administrator on the panel's organization",
			],
			[
				"docker stack deploy -c docker-compose.yml shop --prune",
				'Custom "docker stack" commands is only available to the instance administrator on the panel\'s organization',
			],
			[
				"docker compose build --push",
				'"docker compose build" does not accept --push in a custom command. Use only these flags, each written on its own: --build-arg, --check, --memory, -m, --no-cache, --pull, --quiet, -q, --with-dependencies.',
			],
		] as const) {
			expect(untrustedCommandProblem(sanitizeCommand(command)), command).toBe(
				problem,
			);
			expect(() => bind(command), command).toThrow(problem);
		}
		for (const command of [
			"docker compose --profile web --dry-run up -d --build",
			"docker compose --progress=plain pull && docker compose up -d --no-build",
			'docker compose "up" "-d"',
		]) {
			expect(
				untrustedCommandProblem(sanitizeCommand(command)),
				command,
			).toBeNull();
			expect(() => bind(command), command).not.toThrow();
		}
	});
});

describe("deployCompose", () => {
	const yaml = "services:\n  a:\n    image: alpine\n    privileged: true\n";
	const host = () => {
		const commands: string[] = [];
		const fake = {
			kind: "ssh",
			label: "fake",
			exec: async (command: string, options?: ExecOptions) => {
				commands.push(command, options?.input ?? "");
				if (command.includes(" config --no-env-resolution")) {
					return {
						code: 0,
						output: JSON.stringify({
							services: { a: { image: "alpine", privileged: true } },
						}),
					};
				}
				return {
					code: 0,
					output: command.includes("realpath") ? yaml : "",
				};
			},
			run: async () => "",
			writeFile: async () => {},
			readFile: async () => null,
		} as unknown as Host;
		return { fake, commands };
	};
	const input = (trusted: boolean, command = ""): ComposeJobInput => ({
		compose: {
			id: "c1",
			organizationId: "org1",
			projectId: "p1",
			environmentId: "e1",
			name: "Shop",
			appName: "shop-abc",
			composeType: "docker-compose",
			sourceType: "git",
			composePath: "docker-compose.yml",
			command,
			createEnvFile: false,
			randomize: false,
			suffix: "",
			isolatedDeployment: false,
			isolatedDeploymentsVolume: false,
			pullImages: false,
		},
		composeFile: null,
		env: "",
		projectEnv: "",
		environmentEnv: "",
		domains: [],
		mounts: [],
		serviceNetworks: [],
		trusted,
	});
	const log = { line: () => {}, append: () => {} };

	test("untrusted deploys stop before anything runs", async () => {
		const { fake, commands } = host();
		await expect(
			deployCompose(fake, input(false), { source: { type: "existing" } }, log),
		).rejects.toThrow(/privileged/);
		expect(commands.some((c) => c.includes("compose -p"))).toBe(false);
	});

	test("instance admin deploys keep host-level settings and custom commands", async () => {
		const { fake, commands } = host();
		await deployCompose(
			fake,
			input(true, "run --rm -v /srv:/srv alpine true"),
			{ source: { type: "existing" } },
			log,
		);
		expect(commands.join("\n")).toContain("run --rm -v /srv:/srv alpine true");
	});
});

describe("untrusted jobs run only the checked resolved config", () => {
	const benign = "services:\n  a:\n    image: alpine\n";
	const fakeHost = (resolved: object, real: Record<string, string> = {}) => {
		const commands: string[] = [];
		const fake = {
			kind: "ssh",
			label: "fake",
			exec: async (command: string, options?: ExecOptions) => {
				commands.push(command, options?.input ?? "");
				if (command.includes("config --no-env-resolution --format json")) {
					return { code: 0, output: JSON.stringify(resolved) };
				}
				if (command.includes("realpath -m")) {
					const paths = [...command.matchAll(/'([^']+)'/g)].map((m) => m[1]);
					return {
						code: 0,
						output: paths.map((p) => `${real[p as string] ?? p}\0`).join(""),
					};
				}
				if (command.includes("readlink")) return { code: 0, output: benign };
				return { code: 0, output: "" };
			},
			run: async () => "",
			writeFile: async () => {},
			readFile: async () => null,
		} as unknown as Host;
		return { fake, commands };
	};
	const job = (
		overrides: Partial<ComposeJobInput["compose"]> = {},
	): ComposeJobInput => ({
		compose: {
			id: "c1",
			organizationId: "org1",
			projectId: "p1",
			environmentId: "e1",
			name: "Shop",
			appName: "shop-abc",
			composeType: "docker-compose",
			sourceType: "git",
			composePath: "docker-compose.yml",
			command: "",
			createEnvFile: false,
			randomize: false,
			suffix: "",
			isolatedDeployment: false,
			isolatedDeploymentsVolume: false,
			pullImages: false,
			...overrides,
		},
		composeFile: null,
		env: "SECRET=x",
		projectEnv: "",
		environmentEnv: "",
		domains: [],
		mounts: [],
		serviceNetworks: [],
		trusted: false,
	});
	const log = { line: () => {}, append: () => {} };
	const resolvedFile = "/etc/panara-cloud/compose-state/shop-abc/compose.json";
	const ran = (commands: string[]) =>
		commands.filter((c) => / up -d|stack deploy/.test(c));

	test("settings that only appear after include/extends/interpolation are refused", async () => {
		const { fake, commands } = fakeHost({
			services: { a: { image: "alpine", privileged: true } },
		});
		await expect(
			deployCompose(fake, job(), { source: { type: "existing" } }, log),
		).rejects.toThrow(/services\.a\.privileged/);
		expect(ran(commands)).toEqual([]);
	});

	test("a bind that resolves through a symlink to the host is refused", async () => {
		const source = `${base}/code/data`;
		const { fake, commands } = fakeHost(
			{
				services: {
					a: {
						image: "alpine",
						volumes: [{ type: "bind", source, target: "/d" }],
					},
				},
			},
			{ [source]: "/root" },
		);
		await expect(
			deployCompose(fake, job(), { source: { type: "existing" } }, log),
		).rejects.toThrow(/outside the service's directory/);
		expect(ran(commands)).toEqual([]);
	});

	test("compose.start re-checks the container-writable file", async () => {
		const { fake, commands } = fakeHost({
			services: { a: { image: "alpine", network_mode: "host" } },
		});
		await expect(startCompose(fake, job(), log)).rejects.toThrow(
			/network_mode/,
		);
		expect(ran(commands)).toEqual([]);
	});

	test("deploy and start ask who holds the resolved file's names on the shared network, and run nothing that takes another's", async () => {
		// As docker compose config writes a stack with a domain on `app`.
		const resolved = {
			name: "shop-abc",
			services: {
				app: {
					image: "alpine",
					hostname: "Billing-API-x7k2q9",
					networks: { default: null, "panara-cloud-network": null },
				},
				db: { image: "postgres:17", networks: { default: null } },
			},
			networks: {
				default: { name: "shop-abc_default", ipam: {} },
				"panara-cloud-network": {
					name: "panara-cloud-network",
					ipam: {},
					external: true,
				},
			},
		};
		for (const run of [
			(h: Host, takenNames?: TakenNames) =>
				deployCompose(
					h,
					job(),
					{ source: { type: "existing" }, takenNames },
					log,
				),
			(h: Host, takenNames?: TakenNames) =>
				startCompose(h, job(), log, undefined, takenNames),
		]) {
			const asked: string[][] = [];
			const refused = fakeHost(resolved);
			await expect(
				run(refused.fake, async (names) => {
					asked.push(names);
					return ["Billing-API-x7k2q9"];
				}),
			).rejects.toThrow(
				/services\.app\.hostname: the name "Billing-API-x7k2q9" belongs to another service/,
			);
			expect(asked).toEqual([["app", "Billing-API-x7k2q9"]]);
			expect(ran(refused.commands)).toEqual([]);

			const unasked = fakeHost(resolved);
			await expect(run(unasked.fake)).rejects.toThrow(
				/Could not check the names/,
			);
			expect(ran(unasked.commands)).toEqual([]);

			const free = fakeHost(resolved);
			await run(free.fake, async () => []);
			expect(ran(free.commands)).toHaveLength(1);
		}
	});

	test("deploy and start run the resolved file under the service's project", async () => {
		for (const run of [
			(h: Host) =>
				deployCompose(h, job(), { source: { type: "existing" } }, log),
			(h: Host) => startCompose(h, job(), log),
		]) {
			const { fake, commands } = fakeHost({
				services: { a: { image: "alpine" } },
			});
			await run(fake);
			const [command] = ran(commands);
			expect(command).toContain(`compose -p shop-abc -f ${resolvedFile} up -d`);
		}
	});

	test("custom commands are bound to the service's own project and file", async () => {
		const { fake, commands } = fakeHost({
			services: { a: { image: "alpine" } },
		});
		await deployCompose(
			fake,
			job({ command: "compose --profile web up -d --build" }),
			{ source: { type: "existing" } },
			log,
		);
		expect(ran(commands)[0]).toContain(
			`compose -p shop-abc -f ${resolvedFile} --profile web up -d --build`,
		);
		for (const command of [
			"compose -p other-app down -v",
			"compose up -d && docker compose --project-name other down",
			"compose -f docker-compose.yml -f extra.yml up -d",
			"compose --env-file x.env up -d",
		]) {
			const { fake: other, commands: otherCommands } = fakeHost({
				services: { a: { image: "alpine" } },
			});
			await expect(
				deployCompose(
					other,
					job({ command }),
					{ source: { type: "existing" } },
					log,
				),
				command,
			).rejects.toThrow(/instance administrator/);
			expect(ran(otherCommands)).toEqual([]);
		}
	});

	test("untrusted stacks never source a file from the service directory", async () => {
		const { fake, commands } = fakeHost({
			services: { a: { image: "alpine" } },
		});
		await deployCompose(
			fake,
			job({ composeType: "stack" }),
			{ source: { type: "existing" } },
			log,
		);
		const all = commands.join("\n");
		expect(all).not.toMatch(/\. '\/etc\/panara-cloud\/compose\/shop-abc/);
		expect(all).not.toContain("set -a");
		expect(ran(commands)[0]).toContain(
			`stack deploy -c ${resolvedFile} shop-abc`,
		);
		await expect(
			deployCompose(
				fake,
				job({ composeType: "stack", command: "stack deploy -c x.yml other" }),
				{ source: { type: "existing" } },
				log,
			),
		).rejects.toThrow(/instance administrator/);
	});
});

describe("assertNoPanelVolumes", () => {
	test("refuses the panel's own volumes by name or through volumes_from", () => {
		for (const file of [
			"services:\n  a:\n    image: x\n    volumes: [d:/d]\nvolumes:\n  d:\n    name: panara-cloud-convex-data\n",
			"services:\n  a:\n    image: x\nvolumes:\n  panara-cloud-docker-config:\n    external: true\n",
			"services:\n  a:\n    image: x\n    volumes_from: ['container:panara-cloud-convex']\n",
		]) {
			expect(() => assertNoPanelVolumes(parseCompose(file))).toThrow(
				/panel's own volumes/,
			);
		}
		expect(() =>
			assertNoPanelVolumes(
				parseCompose(
					"services:\n  a:\n    image: x\n    volumes: [data:/d]\nvolumes:\n  data: {}\n",
				),
			),
		).not.toThrow();
	});
});
