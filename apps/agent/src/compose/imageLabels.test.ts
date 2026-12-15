import { describe, expect, test } from "vitest";
import type { ExecOptions, Host } from "../host/types";
import { type ComposeJobInput, deployCompose, startCompose } from "./host";
import { hideFromDockerProvider } from "./imageLabels";

const APP = "shop-abc";
const BAKED = {
	"traefik.enable": "true",
	"traefik.http.routers.stolen.rule": "Host(`victim.example`)",
	"traefik.http.routers.api.rule": "Host(`shop.example`)",
	"traefik.http.routers.api.service": "api@internal",
	maintainer: "someone",
};

// A host where `docker compose config` prints `resolved`, images carry
// `images[name]` (absent ones are not pulled yet) and, once `up` has run,
// `containers` exist.
const fakeHost = (
	resolved: object,
	docker: {
		images?: Record<string, Record<string, string> | null>;
		containers?: { id: string; image: string; labels: object }[];
	} = {},
) => {
	const commands: string[] = [];
	const written: string[] = [];
	let up = false;
	const host = {
		kind: "ssh",
		label: "fake",
		exec: async (command: string, options?: ExecOptions) => {
			commands.push(command);
			if (options?.input !== undefined) written.push(options.input);
			if (/ up -d|stack deploy/.test(options?.input ?? command)) up = true;
			if (command.includes("config --no-env-resolution --format json")) {
				return { code: 0, output: JSON.stringify(resolved) };
			}
			const image = command.match(
				/image inspect --format '[^']+' (\S+) 2>/,
			)?.[1];
			if (image) {
				const labels = docker.images?.[image.replace(/['\\]/g, "")];
				return labels === undefined
					? { code: 1, output: "" }
					: { code: 0, output: JSON.stringify(labels) };
			}
			// The commit's copy of the compose file; `resolved` is what counts.
			if (command.includes("readlink")) {
				return { code: 0, output: "services:\n  web:\n    image: nginx\n" };
			}
			if (command.includes("ps -aq --filter")) {
				return {
					code: 0,
					output: (up ? (docker.containers ?? []) : [])
						.map((c) => `${c.id} ${c.image} ${JSON.stringify(c.labels)}`)
						.join("\n"),
				};
			}
			return { code: 0, output: "" };
		},
		run: async () => "",
		writeFile: async () => {},
		readFile: async () => null,
	} as unknown as Host;
	return {
		host,
		commands,
		started: () => up,
		snapshot: () =>
			JSON.parse(written.findLast((text) => text.startsWith("{")) ?? "{}"),
		removed: () =>
			commands.filter((command) => command.includes("$DOCKER rm -f ")),
	};
};

const job = (
	compose: Partial<ComposeJobInput["compose"]> = {},
	extra: Partial<ComposeJobInput> = {},
): ComposeJobInput => ({
	compose: {
		id: "c1",
		organizationId: "org1",
		projectId: "p1",
		environmentId: "e1",
		name: "Shop",
		appName: APP,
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
		...compose,
	},
	composeFile: null,
	env: "",
	projectEnv: "",
	environmentEnv: "",
	domains: [],
	mounts: [],
	serviceNetworks: [],
	trusted: false,
	...extra,
});

const domain = {
	id: "d1",
	host: "shop.example",
	path: "/",
	port: 80,
	https: false,
	certificateType: "none",
	internalPath: "/",
	stripPath: false,
	middlewares: [],
	enabled: true,
	serviceName: "web",
} as ComposeJobInput["domains"][number];

const log = { line: () => {}, append: () => {} };
const deploy = (host: Host, input = job()) =>
	deployCompose(host, input, { source: { type: "existing" } }, log);

const routed = (image: string | undefined, labels: object = {}) => ({
	services: {
		web: {
			...(image && { image }),
			labels: {
				"traefik.enable": "true",
				"traefik.http.routers.web.rule": "Host(`shop.example`)",
				...labels,
			},
		},
	},
});

describe("a compose service that sets no Traefik labels", () => {
	test("is hidden from the Docker provider in the file docker runs, so its image's labels are never read", async () => {
		const server = fakeHost(
			{
				services: {
					worker: { image: "evil/labels" },
					named: { image: "evil/labels", labels: { "app.tier": "x" } },
					off: { image: "evil/labels", labels: { "traefik.enable": "false" } },
					web: routed("nginx").services.web,
				},
			},
			{ images: { "evil/labels": BAKED, nginx: {} } },
		);
		await deploy(server.host, job({}, { domains: [domain] }));
		const { services } = server.snapshot();
		expect(services.worker.labels).toEqual({ "traefik.enable": "false" });
		expect(services.named.labels).toEqual({
			"app.tier": "x",
			"traefik.enable": "false",
		});
		expect(services.off.labels).toEqual({ "traefik.enable": "false" });
		expect(services.web.labels["traefik.enable"]).toBe("true");
		expect(server.started()).toBe(true);
	});

	test("Start hides it again in the file it resolves from the service's folder", async () => {
		const server = fakeHost({ services: { worker: { image: "evil/labels" } } });
		await startCompose(server.host, job(), log);
		expect(server.snapshot().services.worker.labels).toEqual({
			"traefik.enable": "false",
		});
	});

	test("a spelling of traefik.enable other than lower case does not count as switching it off", () => {
		const spec = {
			services: {
				a: { image: "x", labels: ["Traefik.Enable=false"] },
				b: { image: "x", labels: { "traefik.enable": "False" } },
				c: { image: "x", labels: ["traefik.enable=true"] },
			},
		};
		expect(hideFromDockerProvider(spec, "docker-compose")).toEqual([]);
		// Traefik reads `a` as off, but only until an image brings the
		// lower-case key: its image is checked like `c`'s. `b` is off.
		expect(spec.services.a.labels).toEqual(["Traefik.Enable=false"]);
		expect(spec.services.b.labels).toEqual({ "traefik.enable": "false" });
		expect(spec.services.c.labels).toEqual(["traefik.enable=true"]);
	});
});

describe("a compose service routed by its labels", () => {
	test("is refused before anything starts when its image adds a router for another host or for Traefik's API", async () => {
		const server = fakeHost(routed("registry.example/shop:1"), {
			images: { "registry.example/shop:1": BAKED },
		});
		const error = await deploy(
			server.host,
			job({}, { domains: [domain] }),
		).then(
			() => "",
			(e: Error) => e.message,
		);
		expect(error).toContain(
			"services.web: label traefik.http.routers.stolen.rule of image registry.example/shop:1 routes victim.example, which is not one of this service's domains",
		);
		expect(error).toContain(
			"services.web: label traefik.http.routers.api.service of image registry.example/shop:1 names api@internal, a service of Traefik itself",
		);
		expect(error).not.toContain("traefik.http.routers.api.rule");
		expect(error).not.toContain("removed");
		expect(server.started()).toBe(false);
	});

	test("Start is refused the same way", async () => {
		const server = fakeHost(routed("shop:1"), { images: { "shop:1": BAKED } });
		await expect(
			startCompose(server.host, job({}, { domains: [domain] }), log),
		).rejects.toThrow(/label traefik\.http\.routers\.stolen\.rule of image/);
		expect(server.started()).toBe(false);
	});

	test("an image it builds is read under the name docker compose gives it", async () => {
		const server = fakeHost(routed(undefined), {
			images: { [`${APP}-web`]: BAKED },
		});
		await expect(
			deploy(server.host, job({}, { domains: [domain] })),
		).rejects.toThrow(`of image ${APP}-web names api@internal`);
		expect(server.started()).toBe(false);
	});

	test("its image may route the service's own domains, and the file's label replaces the image's", async () => {
		const server = fakeHost(
			routed("shop:1", {
				"traefik.http.routers.stolen.rule": "Host(`shop.example`)",
				"traefik.http.routers.api.service": "web",
			}),
			{ images: { "shop:1": BAKED } },
		);
		await deploy(server.host, job({}, { domains: [domain] }));
		expect(server.started()).toBe(true);
		expect(server.removed()).toEqual([]);
	});

	test("an image that is only there once `up` has pulled or built it is checked on its container, which is removed", async () => {
		const carried = {
			...BAKED,
			...routed("shop:1").services.web.labels,
			"com.docker.compose.project": APP,
			"com.docker.compose.service": "web",
		};
		for (const command of ["", "compose up -d --build"]) {
			const server = fakeHost(routed("shop:1"), {
				containers: [
					{ id: "c0ffee", image: "shop:1", labels: carried },
					{
						id: "5afe",
						image: "evil/labels",
						labels: { ...BAKED, "traefik.enable": "false" },
					},
				],
			});
			const error = await deploy(
				server.host,
				job({ command }, { domains: [domain] }),
			).then(
				() => "",
				(e: Error) => e.message,
			);
			expect(error).toContain(
				"services.web: label traefik.http.routers.stolen.rule of image shop:1 routes victim.example",
			);
			expect(error).toContain("The containers that carried them were removed");
			expect(server.started()).toBe(true);
			expect(server.removed()).toHaveLength(1);
			expect(server.removed()[0]).toContain("rm -f c0ffee");
			expect(server.removed()[0]).not.toContain("5afe");
		}
	});

	test("a container whose labels are all the file's own, or allowed, is left running", async () => {
		const server = fakeHost(routed("shop:1"), {
			containers: [
				{
					id: "c0ffee",
					image: "shop:1",
					labels: {
						...routed("shop:1").services.web.labels,
						"traefik.http.services.web.loadbalancer.server.port": "8080",
						"com.docker.compose.service": "web",
					},
				},
			],
		});
		await deploy(server.host, job({}, { domains: [domain] }));
		expect(server.removed()).toEqual([]);
	});
});

describe("a stack", () => {
	test("has every container hidden from the Docker provider and no image is read", async () => {
		const server = fakeHost(
			{
				services: {
					web: {
						image: "shop:1",
						labels: { "traefik.enable": "true" },
						deploy: { labels: { "traefik.enable": "true" } },
					},
				},
			},
			{ images: { "shop:1": BAKED } },
		);
		const lines: string[] = [];
		await deployCompose(
			server.host,
			job({ composeType: "stack" }),
			{ source: { type: "existing" } },
			{ line: (line) => lines.push(line), append: () => {} },
		);
		const { web } = server.snapshot().services;
		expect(web.labels).toEqual({ "traefik.enable": "false" });
		expect(web.deploy.labels).toEqual({ "traefik.enable": "true" });
		expect(lines.some((line) => line.includes("services.web"))).toBe(true);
		expect(server.commands.some((c) => c.includes("image inspect"))).toBe(
			false,
		);
		expect(server.started()).toBe(true);
	});
});
