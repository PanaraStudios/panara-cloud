import { describe, expect, test, vi } from "vitest";
import type { Host } from "../../host";
import {
	DASHBOARD_CONFIG_PATH,
	dashboardRoutingConfig,
	ensureTraefikConfig,
	MAIN_CONFIG_PATH,
	mainTraefikConfig,
	toYaml,
} from "../../infra/traefik/config";
import type { JobContext } from "../types";

let files: Record<string, string> = {};
const host = {
	readFile: async (path: string) => files[path] ?? null,
	writeFile: async (path: string, content: string) => {
		files[path] = content;
	},
	run: async (command: string) => {
		const removed = /^rm -f '?([^' ]+)/.exec(command)?.[1];
		if (removed) delete files[removed];
		return "";
	},
	exec: async () => ({ code: 0, output: "" }),
	docker: () => ({
		getContainer: () => ({
			inspect: async () => {
				throw new Error("no such container");
			},
		}),
	}),
} as unknown as Host;

vi.mock("../../host", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../host")>()),
	withHost: async (
		_target: unknown,
		_signal: unknown,
		fn: (host: Host) => Promise<unknown>,
	) => fn(host),
}));
vi.mock("../../infra/gpu", () => ({
	checkGpuStatus: async () => ({ available: false }),
}));

const { inspect } = await import("./host");

const run = async (what: string) => {
	const reported: { kind: string; data: unknown }[] = [];
	const ctx = {
		claim: {
			jobId: "job",
			leaseId: "lease",
			spec: { kind: "infra.inspect", what },
		},
		signal: new AbortController().signal,
		getTarget: async () => ({ type: "ssh", serverId: "s1" }),
		log: { line: () => {} },
		convex: {
			mutation: async (_ref: unknown, args: { kind: string; data: string }) => {
				reported.push({ kind: args.kind, data: JSON.parse(args.data) });
			},
		},
	} as unknown as JobContext;
	await inspect(ctx);
	return reported;
};

describe("a host that could not be reached when its dashboard got a password", () => {
	test("says its Traefik still has the unauthenticated API whenever a job reads it", async () => {
		files = {
			[MAIN_CONFIG_PATH]: toYaml({
				...mainTraefikConfig(true),
				api: { insecure: true, dashboard: true },
			}),
		};
		expect(await run("gpu")).toEqual([
			{ kind: "traefik", data: expect.objectContaining({ insecureApi: true }) },
			{ kind: "gpu", data: { available: false } },
		]);
		expect(await run("traefik")).toEqual([
			{ kind: "traefik", data: expect.objectContaining({ insecureApi: true }) },
		]);
	});

	test("a host without that API reports only what was asked", async () => {
		const users = ["admin:$2y$10$hash"];
		for (const host of [
			{ [MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true)) },
			{
				[MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true, true)),
				[DASHBOARD_CONFIG_PATH]: toYaml(dashboardRoutingConfig(users)),
			},
		]) {
			files = host;
			expect(await run("gpu")).toEqual([
				{ kind: "gpu", data: { available: false } },
			]);
			expect(await run("traefik")).toEqual([
				{
					kind: "traefik",
					data: expect.objectContaining({ insecureApi: false }),
				},
			]);
		}
		files = {};
		expect(await run("gpu")).toEqual([
			{ kind: "gpu", data: { available: false } },
		]);
	});
});

describe("a host whose dashboard is off and whose Traefik still has the api block of an older release", () => {
	const older = () => ({
		[MAIN_CONFIG_PATH]: toYaml({
			...mainTraefikConfig(true),
			api: { dashboard: true },
		}),
	});

	test("says so whenever a job reads it, so its Traefik is applied", async () => {
		files = older();
		expect(await run("gpu")).toEqual([
			{ kind: "traefik", data: expect.objectContaining({ insecureApi: true }) },
			{ kind: "gpu", data: { available: false } },
		]);
		expect(await run("traefik")).toEqual([
			{ kind: "traefik", data: expect.objectContaining({ insecureApi: true }) },
		]);
	});

	test("is reported with an empty api block too, and with a dashboard whose router has no password", async () => {
		files = { [MAIN_CONFIG_PATH]: "api: {}\n" };
		expect(await run("traefik")).toEqual([
			{ kind: "traefik", data: expect.objectContaining({ insecureApi: true }) },
		]);
		files = { [MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true, true)) };
		expect(await run("traefik")).toEqual([
			{ kind: "traefik", data: expect.objectContaining({ insecureApi: true }) },
		]);
	});

	test("is not reported again once applied, dashboard off or on", async () => {
		for (const dashboard of [null, ["admin:$2y$10$hash"]]) {
			files = older();
			await ensureTraefikConfig(host, { swarmWorker: false, dashboard });
			expect(await run("gpu")).toEqual([
				{ kind: "gpu", data: { available: false } },
			]);
		}
	});
});
