import { describe, expect, test } from "vitest";
import { goldenFile } from "../../testing/golden";
import {
	addDomainsToCompose,
	addExternalNetworkToRoot,
	addNetworkToService,
	type ComposeSpec,
	createDomainLabels,
} from "./compose";
import type { RoutingDomain } from "./routing";

const golden = goldenFile(`${__dirname}/composeLabels.golden.json`);

// Strings keep key order, which matters for map-style labels.
const pin = (name: string, value: unknown) =>
	golden(name, JSON.stringify(value, null, 2));

const domain = (over: Partial<RoutingDomain> = {}): RoutingDomain => ({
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
	serviceName: "web",
	...over,
});

const VARIANTS: Record<string, Partial<RoutingDomain>> = {
	plain: {},
	https: { https: true, certificateType: "letsencrypt" },
	httpsNone: { https: true, certificateType: "none" },
	customResolver: {
		https: true,
		certificateType: "custom",
		customCertResolver: "myresolver",
	},
	customNoResolver: { https: true, certificateType: "custom" },
	pathStrip: { path: "/api", stripPath: true },
	pathNoStrip: { path: "/api" },
	internal: { internalPath: "/v2" },
	allPrefixes: {
		https: true,
		certificateType: "letsencrypt",
		path: "/api",
		stripPath: true,
		internalPath: "/v2",
		middlewares: ["auth@file", "rate@file"],
	},
	middlewaresOnly: { middlewares: ["auth@file"] },
	customEntry: { customEntrypoint: "tcp8080" },
	customEntryHttps: {
		customEntrypoint: "tcp8080",
		https: true,
		certificateType: "letsencrypt",
		path: "/x",
		stripPath: true,
		internalPath: "/y",
		middlewares: ["m@file"],
	},
	customEntryHttpsNone: {
		customEntrypoint: "tcp8080",
		https: true,
		certificateType: "none",
	},
};

describe("createDomainLabels", () => {
	for (const [name, over] of Object.entries(VARIANTS)) {
		for (const entrypoint of ["web", "websecure", "tcp8080"]) {
			test(`${name} on ${entrypoint}`, () => {
				pin(
					`labels-${name}-${entrypoint}`,
					createDomainLabels("shop", domain(over), entrypoint),
				);
			});
		}
	}
});

const baseSpec = (): ComposeSpec => ({
	services: {
		web: {
			image: "nginx",
			labels: [
				"keep=me",
				"traefik.http.routers.shop-d1-web.rule=Host(`old`)",
				"traefik.http.services.shop-d1-web.loadbalancer.server.port=1",
				"traefik.http.middlewares.stripprefix-shop-d1.stripprefix.prefixes=/o",
				"traefik.http.middlewares.addprefix-shop-d1.addprefix.prefix=/o",
				"traefik.http.routers.shop-d10-web.rule=Host(`other`)",
				"traefik.http.routers.other-d1-web.rule=Host(`other`)",
			],
			networks: ["backend"],
		},
		worker: {
			image: "worker",
			labels: {
				keep: "me",
				"traefik.http.routers.shop-d2-web.rule": "Host(`old`)",
			},
			networks: { backend: { aliases: ["w"] } },
		},
		db: { image: "postgres" },
		host: { image: "x", network_mode: "host" },
	},
	networks: { backend: {} },
});

const stackSpec = (): ComposeSpec => ({
	services: {
		web: {
			image: "nginx",
			deploy: {
				replicas: 2,
				labels: ["keep=me", "traefik.http.routers.shop-d1-websecure.tls=true"],
			},
		},
		worker: {
			image: "worker",
			deploy: { labels: { keep: "me", "traefik.enable": "false" } },
		},
		bare: { image: "x" },
		nodeploy: { image: "y", labels: ["traefik.http.routers.shop-d1-web.x=1"] },
	},
});

type Case = {
	spec: () => ComposeSpec;
	composeType: "docker-compose" | "stack";
	domains: RoutingDomain[];
	isolatedNetwork?: string;
};

const CASES: Record<string, Case> = {
	composeArray: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [domain(VARIANTS.allPrefixes)],
	},
	composeMap: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [domain({ id: "d2", serviceName: "worker", https: true })],
	},
	composeTwoDomains: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [
			domain(),
			domain({ id: "d3", host: "b.example.com", ...VARIANTS.https }),
			domain({ id: "d2", serviceName: "worker", ...VARIANTS.customEntry }),
		],
	},
	composeNoLabels: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [domain({ serviceName: "db", ...VARIANTS.customEntryHttps })],
	},
	composeDisabled: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [
			domain({ enabled: false }),
			domain({ id: "d4", enabled: false, serviceName: "host" }),
			domain({ id: "d5", enabled: false, serviceName: "missing" }),
			domain({ id: "d6", enabled: false, serviceName: undefined }),
		],
	},
	composeNetworkMode: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [domain({ serviceName: "host" })],
	},
	composeIsolated: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [domain(), domain({ id: "d2", serviceName: "worker" })],
		isolatedNetwork: "shop-net",
	},
	composeIsolatedDisabled: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [domain({ enabled: false, serviceName: "db" })],
		isolatedNetwork: "shop-net",
	},
	composeNoDomains: {
		spec: baseSpec,
		composeType: "docker-compose",
		domains: [],
	},
	composeTwice: {
		spec: () =>
			addDomainsToCompose(baseSpec(), {
				appName: "shop",
				composeType: "docker-compose",
				domains: [domain(VARIANTS.https)],
			}),
		composeType: "docker-compose",
		domains: [domain(VARIANTS.https)],
	},
	stackArray: {
		spec: stackSpec,
		composeType: "stack",
		domains: [domain(VARIANTS.allPrefixes)],
	},
	stackMap: {
		spec: stackSpec,
		composeType: "stack",
		domains: [domain({ id: "d2", serviceName: "worker", ...VARIANTS.https })],
	},
	stackBare: {
		spec: stackSpec,
		composeType: "stack",
		domains: [domain({ serviceName: "bare" })],
	},
	stackNoDeploy: {
		spec: stackSpec,
		composeType: "stack",
		domains: [domain({ serviceName: "nodeploy" })],
	},
	stackIsolated: {
		spec: stackSpec,
		composeType: "stack",
		domains: [domain()],
		isolatedNetwork: "shop-net",
	},
	noServices: {
		spec: () => ({ version: "3" }),
		composeType: "docker-compose",
		domains: [domain({ enabled: false })],
	},
};

describe("addDomainsToCompose", () => {
	for (const [name, c] of Object.entries(CASES)) {
		test(name, () => {
			const spec = c.spec();
			const result = addDomainsToCompose(spec, {
				appName: "shop",
				composeType: c.composeType,
				domains: c.domains,
				isolatedNetwork: c.isolatedNetwork,
			});
			expect(result).toBe(spec);
			pin(`compose-${name}`, result);
		});
	}

	test("refuses a routed domain without a usable service", () => {
		const errors = [
			domain({ serviceName: undefined }),
			domain({ serviceName: "" }),
			domain({ serviceName: "missing" }),
		].map((d) => {
			try {
				addDomainsToCompose(baseSpec(), {
					appName: "shop",
					composeType: "docker-compose",
					domains: [d],
				});
				return "no error";
			} catch (error) {
				return (error as Error).message;
			}
		});
		pin("compose-errors", errors);
	});
});

describe("network helpers", () => {
	test("joins a service to the routing network and the default one", () => {
		const cases = [
			addNetworkToService(undefined),
			addNetworkToService(["default"]),
			addNetworkToService(["a"], "own"),
			addNetworkToService({ a: { aliases: ["x"] } }),
			addNetworkToService({ default: null, "panara-cloud-network": {} }),
			addExternalNetworkToRoot(undefined),
			addExternalNetworkToRoot({ a: {}, "panara-cloud-network": {} }, "x"),
		];
		pin("networks", cases);
	});

	test("an array of networks is extended in place", () => {
		const nets = ["a"];
		expect(addNetworkToService(nets)).toBe(nets);
		const map = { a: {} };
		expect(addNetworkToService(map)).toBe(map);
	});
});
