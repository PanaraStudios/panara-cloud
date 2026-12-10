import type Dockerode from "dockerode";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dockerError, goldenFile, recordingHost } from "../../testing/golden";
import {
	ensureTraefik,
	lastLogLine,
	readTraefikState,
	recreateTraefik,
	restoreInterruptedTraefik,
	type TraefikOptions,
} from "./container";

const golden = goldenFile(`${__dirname}/recreate.golden.json`);

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

// How a container behaves once started: "ok" stays up, "crashloop" keeps
// being restarted by Docker, "refuse" fails the start call.
type Start = "ok" | "crashloop" | "refuse";

type Box = {
	Id: string;
	name: string;
	running: boolean;
	status: string;
	starts: number;
	start?: Start;
	// Removing it fails.
	stuck?: boolean;
	env?: string[];
	image?: string;
	networks?: Record<string, { NetworkID: string; Aliases?: string[] }>;
	ports?: { PublicPort?: number }[];
	bindings?: Record<string, { HostPort: string }[]>;
};

const frame = (text: string) => {
	const header = Buffer.alloc(8);
	header[0] = 2;
	header.writeUInt32BE(Buffer.byteLength(text), 4);
	return Buffer.concat([header, Buffer.from(text)]);
};

// An in-memory Docker that keeps containers by id and name and records every
// call as "<method> <ref>" with its arguments.
const simulate = (boxes: Box[], next: Partial<Box> = {}) => {
	const calls: { call: string; args: unknown[] }[] = [];
	const find = (ref: string) =>
		boxes.find((box) => box.Id === ref || box.name === ref);
	const record = (call: string, args: unknown[]) => calls.push({ call, args });
	const handle = (ref: string) => {
		const act =
			(method: string, run: (box: Box, ...args: never[]) => unknown) =>
			async (...args: unknown[]) => {
				record(`${method} ${ref}`, args);
				const box = find(ref);
				if (!box) throw dockerError(404);
				return run(box, ...(args as never[]));
			};
		return {
			id: ref,
			inspect: act("inspect", (box) => {
				if (box.running && box.start === "crashloop") box.starts++;
				return {
					Id: box.Id,
					Config: { Image: box.image ?? "traefik:v3.8.0", Env: box.env ?? [] },
					State: {
						Status: box.status,
						Running: box.running,
						StartedAt: `t${box.starts}`,
					},
					NetworkSettings: { Networks: box.networks ?? {} },
					HostConfig: { PortBindings: box.bindings ?? {} },
				};
			}),
			remove: act("remove", (box) => {
				if (box.stuck) throw dockerError(500);
				boxes.splice(boxes.indexOf(box), 1);
			}),
			start: act("start", (box) => {
				if (box.start === "refuse")
					throw new Error("port is already allocated");
				box.running = true;
				box.status = "running";
				box.starts++;
			}),
			stop: act("stop", (box) => {
				box.running = false;
				box.status = "exited";
			}),
			restart: act("restart", () => {}),
			rename: act("rename", (box, options: { name: string }) => {
				if (find(options.name)) throw dockerError(409);
				box.name = options.name;
			}),
			logs: act("logs", () =>
				Buffer.concat([
					frame("starting\n"),
					frame("\u001b[31mERR\u001b[0m field not found: entryPoints\n"),
				]),
			),
		};
	};
	const docker = {
		getContainer: (ref: string) => handle(ref),
		createContainer: async (options: { name: string }) => {
			record("createContainer", [options]);
			boxes.push({
				Id: "new-id",
				name: options.name,
				running: false,
				status: "created",
				starts: 0,
				...next,
			});
			return handle("new-id");
		},
		listContainers: async () => {
			record("listContainers", []);
			return boxes
				.filter((box) => box.running)
				.map((box) => ({
					Id: box.Id,
					Names: [`/${box.name}`],
					Ports: box.ports ?? [],
				}));
		},
		getNetwork: (id: string) => ({
			connect: async (options: unknown) => record(`connect ${id}`, [options]),
		}),
		getImage: (ref: string) => ({
			inspect: async () => ({
				RepoDigests: [`${ref.split(":")[0]}@sha256:aaaa`],
			}),
		}),
	} as unknown as Dockerode;
	const recorded = recordingHost();
	return {
		calls,
		boxes,
		host: { ...recorded.host, docker: () => docker },
	};
};

const box = (name: string, fields: Partial<Box> = {}): Box => ({
	Id: `${name}-id`,
	name,
	running: true,
	status: "running",
	starts: 1,
	...fields,
});

const OPTIONS: TraefikOptions = {
	env: null,
	additionalPorts: [{ targetPort: 9000, publishedPort: 9000, protocol: "tcp" }],
	dashboard: true,
};

const settle = async <T>(promise: Promise<T>) => {
	const outcome = promise.then(
		(value) => ({ value }),
		(error: Error) => ({ error: error.message }),
	);
	await vi.runAllTimersAsync();
	return outcome;
};

const names = (boxes: Box[]) =>
	boxes.map((b) => `${b.name}:${b.Id}:${b.running ? "up" : "down"}`).sort();

describe("restoring an interrupted recreate", () => {
	test.each([
		["nothing to do", [box("panara-cloud-traefik")]],
		[
			"a created container and a backup",
			[
				box("panara-cloud-traefik", { running: false, status: "created" }),
				box("panara-cloud-traefik-previous", {
					running: false,
					status: "exited",
				}),
			],
		],
		[
			"a stopped current and a leftover next",
			[
				box("panara-cloud-traefik", { running: false, status: "exited" }),
				box("panara-cloud-traefik-next", { running: false, status: "created" }),
			],
		],
		[
			"only a running backup",
			[
				box("panara-cloud-traefik-previous"),
				box("panara-cloud-traefik-next", { running: false, status: "created" }),
			],
		],
	])("%s", async (name, boxes) => {
		const sim = simulate(boxes);
		await restoreInterruptedTraefik(sim.host);
		golden(`restore ${name}`, { calls: sim.calls, after: names(sim.boxes) });
	});
});

describe("recreating Traefik", () => {
	test("a first container", async () => {
		const sim = simulate([]);
		const log: string[] = [];
		expect(
			await settle(recreateTraefik(sim.host, OPTIONS, (l) => log.push(l))),
		).toEqual({ value: undefined });
		golden("recreate first", {
			calls: sim.calls,
			after: names(sim.boxes),
			log,
		});
	});

	test("replacing a running one, keeping env and other networks", async () => {
		const sim = simulate([
			box("panara-cloud-traefik", {
				env: ["PATH=/usr/bin", "CF_DNS_API_TOKEN=x"],
				networks: {
					"panara-cloud-network": { NetworkID: "n0" },
					extra: { NetworkID: "n1", Aliases: ["edge"] },
				},
			}),
			box("panara-cloud-traefik-previous", {
				running: false,
				status: "exited",
			}),
		]);
		const log: string[] = [];
		expect(
			await settle(
				recreateTraefik(sim.host, { ...OPTIONS, dashboard: false }, (l) =>
					log.push(l),
				),
			),
		).toEqual({ value: undefined });
		golden("recreate replace", {
			calls: sim.calls,
			after: names(sim.boxes),
			log,
		});
	});

	test("a new container that crash-loops brings the old one back", async () => {
		const sim = simulate([box("panara-cloud-traefik")], { start: "crashloop" });
		const outcome = await settle(recreateTraefik(sim.host, OPTIONS));
		expect(outcome).toEqual({
			error:
				"The new Traefik container stopped right after starting: ERR field not found: entryPoints. The previous Traefik was restored.",
		});
		golden("recreate crashloop", { calls: sim.calls, after: names(sim.boxes) });
	});

	test("a start refused with no previous Traefik", async () => {
		const sim = simulate([], { start: "refuse" });
		expect(await settle(recreateTraefik(sim.host, OPTIONS))).toEqual({
			error: "port is already allocated",
		});
		golden("recreate refused", { calls: sim.calls, after: names(sim.boxes) });
	});

	test("a failure before the old one is moved aside restarts it if needed", async () => {
		const sim = simulate([
			box("panara-cloud-traefik", { running: false, status: "exited" }),
			box("panara-cloud-traefik-previous", {
				running: false,
				status: "exited",
			}),
		]);
		const docker = sim.host.docker() as unknown as {
			createContainer: () => Promise<never>;
		};
		docker.createContainer = async () => {
			throw new Error("no such image");
		};
		expect(await settle(recreateTraefik(sim.host, OPTIONS))).toEqual({
			error: "no such image",
		});
		golden("recreate create fails", {
			calls: sim.calls,
			after: names(sim.boxes),
		});
	});

	test("a stopped Traefik that can't be moved aside is started again", async () => {
		const sim = simulate([
			box("panara-cloud-traefik"),
			box("panara-cloud-traefik-previous", {
				running: false,
				status: "exited",
				stuck: true,
			}),
		]);
		expect(await settle(recreateTraefik(sim.host, OPTIONS))).toEqual({
			error: "HTTP 409",
		});
		golden("recreate rename fails", {
			calls: sim.calls,
			after: names(sim.boxes),
		});
	});

	test("ports another container publishes are refused", async () => {
		const sim = simulate([
			box("panara-cloud-traefik"),
			box("app", { ports: [{ PublicPort: 9000 }] }),
		]);
		expect(await settle(recreateTraefik(sim.host, OPTIONS))).toEqual({
			error: "Port 9000 is already in use by app",
		});
	});

	test("ensureTraefik only creates a missing container", async () => {
		const present = simulate([box("panara-cloud-traefik")]);
		expect(await settle(ensureTraefik(present.host, OPTIONS))).toEqual({
			value: "exists",
		});
		const missing = simulate([]);
		expect(await settle(ensureTraefik(missing.host, OPTIONS))).toEqual({
			value: "created",
		});
	});
});

test("reading the Traefik state", async () => {
	const sim = simulate([
		box("panara-cloud-traefik", {
			image: "traefik:v3.1.0@sha256:abc",
			env: ["PATH=/bin", "A=1"],
			bindings: {
				"80/tcp": [{ HostPort: "80" }],
				"8080/tcp": [{ HostPort: "8080" }],
				"9000/udp": [{ HostPort: "9001" }],
				"9100/tcp": [{ HostPort: "" }],
			},
		}),
	]);
	golden("state", await readTraefikState(sim.host));
	golden("state missing", await readTraefikState(simulate([]).host));
});

test("the last log line of framed container logs", () => {
	expect(
		lastLogLine(
			Buffer.concat([frame("a\n"), frame(`\u001b[1mb${"x".repeat(400)}\n`)]),
		),
	).toBe(`b${"x".repeat(299)}`);
	expect(lastLogLine(Buffer.alloc(5))).toBe("");
});
