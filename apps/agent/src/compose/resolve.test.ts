import { describe, test } from "vitest";
import type { RoutingDomain } from "../infra/traefik";
import { goldenFile } from "../testing/golden";
import {
	addIsolatedNetwork,
	applyPanaraCloudLabels,
	applyServiceNetworks,
	type ComposeSpec,
	parseCompose,
	type ResolveInput,
	resolveComposeSpec,
	stringifyCompose,
} from "./transforms";

const golden = goldenFile(`${__dirname}/resolve.golden.json`);

const SOURCE = `
services:
  web:
    image: nginx
    labels:
      - keep=me
      - panara-cloud.project=stale
      - no-equals-sign
      - traefik.docker.network=panara-cloud-network
    networks: [backend, panara-cloud-network, default]
    deploy:
      labels: [traefik.swarm.network=panara-cloud-network, other=1]
  worker:
    image: worker
    labels:
      keep: me
      panara-cloud.service.id: stale
    networks:
      backend: { aliases: [w] }
      panara-cloud-network: {}
  db:
    image: postgres
    deploy: { replicas: 1 }
  sidecar:
    image: x
    network_mode: service:web
networks:
  backend: {}
  panara-cloud-network: { external: true }
`;

const spec = (): ComposeSpec => parseCompose(SOURCE);

const domain = (over: Partial<RoutingDomain> = {}): RoutingDomain => ({
	id: "d1",
	host: "app.example.com",
	path: "/",
	port: 80,
	https: true,
	certificateType: "letsencrypt",
	internalPath: "/",
	stripPath: false,
	middlewares: [],
	enabled: true,
	serviceName: "web",
	...over,
});

const input = (over: Partial<ResolveInput> = {}): ResolveInput => ({
	composeId: "c1",
	name: "Shop $tack",
	appName: "shop",
	composeType: "docker-compose",
	organizationId: "org1",
	projectId: "p1",
	environmentId: "e1",
	randomize: false,
	suffix: "",
	isolatedDeployment: false,
	isolatedDeploymentsVolume: false,
	domains: [domain()],
	serviceNetworks: [],
	...over,
});

const pin = (name: string, value: ComposeSpec) =>
	golden(name, stringifyCompose(value));

describe("resolveComposeSpec", () => {
	const CASES: Record<string, Partial<ResolveInput>> = {
		compose: {},
		stack: { composeType: "stack" },
		randomized: { randomize: true, suffix: "1a2b3c4d" },
		isolated: { isolatedDeployment: true, isolatedDeploymentsVolume: true },
		detach: {
			serviceNetworks: [
				{
					serviceName: "web",
					networks: ["edge"],
					detachPanaraCloudNetwork: true,
				},
				{ serviceName: "worker", networks: [], detachPanaraCloudNetwork: true },
				{
					serviceName: "missing",
					networks: ["x"],
					detachPanaraCloudNetwork: true,
				},
			],
			domains: [],
		},
		detachStack: {
			composeType: "stack",
			serviceNetworks: [
				{
					serviceName: "web",
					networks: ["edge"],
					detachPanaraCloudNetwork: true,
				},
			],
		},
		extraNetworks: {
			serviceNetworks: [
				{
					serviceName: "db",
					networks: ["edge", "metrics"],
					detachPanaraCloudNetwork: false,
				},
			],
			domains: [],
		},
		isolatedExtra: {
			isolatedDeployment: true,
			serviceNetworks: [
				{
					serviceName: "db",
					networks: ["edge"],
					detachPanaraCloudNetwork: true,
				},
			],
		},
	};
	for (const [name, over] of Object.entries(CASES)) {
		test(name, () => {
			pin(`resolve-${name}`, resolveComposeSpec(spec(), input(over)));
		});
	}
});

describe("pieces", () => {
	test("Panara Cloud labels on array, map and missing labels", () => {
		const labelled = (composeType: "docker-compose" | "stack") =>
			applyPanaraCloudLabels(spec(), {
				composeId: "c$1",
				name: "Shop $tack",
				composeType,
				organizationId: "org1",
				projectId: "p1",
				environmentId: "e1",
			});
		pin("labels-compose", labelled("docker-compose"));
		pin("labels-stack", labelled("stack"));
	});

	test("isolated network with and without volume suffixes", () => {
		pin("isolated-plain", addIsolatedNetwork(spec(), "shop", false));
		pin(
			"isolated-volumes",
			addIsolatedNetwork(
				parseCompose(
					"services:\n  a:\n    image: x\n    volumes: [data:/d]\n    networks: [shop]\nvolumes:\n  data: {}\n",
				),
				"shop",
				true,
			),
		);
		pin("isolated-none", addIsolatedNetwork({ services: {} }, "shop", false));
	});

	test("service networks", () => {
		const configs = [
			{
				serviceName: "web",
				networks: ["edge"],
				detachPanaraCloudNetwork: true,
			},
			{
				serviceName: "worker",
				networks: ["edge"],
				detachPanaraCloudNetwork: true,
			},
		];
		pin("networks-shared", applyServiceNetworks(spec(), configs, false));
		pin("networks-isolated", applyServiceNetworks(spec(), configs, true));
		pin(
			"networks-empty",
			applyServiceNetworks({ services: { a: { image: "x" } } }, [], false),
		);
	});
});
