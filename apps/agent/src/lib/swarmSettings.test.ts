import { describe, expect, test } from "vitest";
import { buildServiceSpec as buildApplicationSpec } from "../applications/service";
import {
	buildServiceSpec as buildDatabaseSpec,
	type DatabaseServiceInput,
} from "../databases/service";
import { serviceDeployWarnings } from "./swarm";

const application = (
	resources: { shmSize?: string },
	mounts: Parameters<typeof buildApplicationSpec>[0]["mounts"] = [],
	swarm: Parameters<typeof buildApplicationSpec>[0]["swarm"] = {},
) =>
	buildApplicationSpec({
		appName: "example-swarm-app",
		image: "nginx:alpine",
		env: [],
		command: null,
		args: [],
		replicas: 1,
		trusted: true,
		swarm,
		resources,
		mounts,
		ports: [],
		labels: {
			organizationId: "org",
			projectId: "p",
			environmentId: "e",
			serviceKind: "application",
			serviceId: "a1",
			serviceName: "Web",
		},
	});

// TaskSpec is a union. ContainerSpec exists only on the container variant.
const containerOf = (spec: { TaskTemplate?: unknown }) =>
	(
		spec.TaskTemplate as
			| {
					ContainerSpec?: {
						HealthCheck?: { Test?: string[]; Interval?: number };
						Mounts?: {
							Target?: string;
							Type?: string;
							Source?: string;
							TmpfsOptions?: { SizeBytes?: number; Mode?: number };
						}[];
					};
			  }
			| undefined
	)?.ContainerSpec;

const mountsOf = (spec: { TaskTemplate?: unknown }) =>
	containerOf(spec)?.Mounts ?? [];

const database = (shmSize?: string): DatabaseServiceInput => ({
	databaseId: "db1",
	organizationId: "org",
	projectId: "p",
	environmentId: "e",
	engine: "postgres",
	name: "Main",
	appName: "example-swarm-db",
	dockerImage: "postgres:17",
	replicas: 1,
	env: "",
	projectEnv: "",
	environmentEnv: "",
	credentials: { databaseName: "shop", databaseUser: "shop", password: "pw" },
	mounts: [
		{
			type: "volume",
			volumeName: "example-swarm-db-data",
			mountPath: "/var/lib/postgresql/data",
		},
	],
	shmSize,
});

describe("log driver", () => {
	test("puts json-file options on the task template", () => {
		const spec = application({}, [], {
			logDriverSwarm: {
				Name: "json-file",
				Options: [
					{ key: "max-size", value: "10m" },
					{ key: "max-file", value: "3" },
				],
			},
		});
		expect(spec.TaskTemplate?.LogDriver).toEqual({
			Name: "json-file",
			Options: { "max-size": "10m", "max-file": "3" },
		});
	});

	test("leaves the driver off the spec when the setting is empty", () => {
		expect(application({}).TaskTemplate).not.toHaveProperty("LogDriver");
		const cleared = application({}, [], { logDriverSwarm: { Name: "  " } });
		expect(cleared.TaskTemplate).not.toHaveProperty("LogDriver");
	});

	test("replaces the driver on a database service", () => {
		const spec = buildDatabaseSpec({
			...database(),
			logDriverSwarm: { Name: "local" },
		});
		expect(spec.TaskTemplate?.LogDriver).toEqual({ Name: "local" });
	});

	test("rejects a driver name Docker would not accept", () => {
		expect(() =>
			application({}, [], { logDriverSwarm: { Name: "not a driver" } }),
		).toThrow(/json-file/);
	});
});

const healthOf = (spec: { TaskTemplate?: unknown }) =>
	containerOf(spec)?.HealthCheck;

describe("health check normalization", () => {
	test("sends a check saved in Docker's form as it is", () => {
		const saved = {
			Test: ["CMD-SHELL", "curl -f http://localhost/ || exit 1"],
			Interval: 1_000_000_000,
		};
		expect(healthOf(application({}, [], { healthCheckSwarm: saved }))).toEqual(
			saved,
		);
		expect(
			healthOf(
				application({}, [], {
					healthCheckSwarm: { Test: ["cmd", "true"] },
				}),
			),
		).toEqual({ Test: ["cmd", "true"] });
	});

	test("keeps a one-field check from before 0.1.11 as stored", () => {
		// Docker never ran it; running it now could fail a healthy service.
		const pasted = { Test: ["curl -f http://localhost/ || exit 1"] };
		expect(healthOf(application({}, [], { healthCheckSwarm: pasted }))).toEqual(
			pasted,
		);
	});

	test("does not replace a blank test with NONE", () => {
		expect(
			healthOf(application({}, [], { healthCheckSwarm: { Test: [""] } })),
		).toBeUndefined();
		expect(
			healthOf(
				application({}, [], {
					healthCheckSwarm: { Test: [], Interval: 1_000_000_000 },
				}),
			),
		).toEqual({ Interval: 1_000_000_000 });
	});

	test("treats a database health check the same way", () => {
		const saved = { Test: ["CMD-SHELL", "[ -f /tmp/ready ]"] };
		expect(
			healthOf(buildDatabaseSpec({ ...database(), healthCheckSwarm: saved })),
		).toEqual(saved);
		const pasted = { Test: ["[ -f /tmp/ready ]"] };
		expect(
			healthOf(buildDatabaseSpec({ ...database(), healthCheckSwarm: pasted })),
		).toEqual(pasted);
	});

	test("sends a stored check that does not start with CMD unchanged", () => {
		const legacy = {
			Test: ["curl", "-f", "http://127.0.0.1/"],
			Interval: 5_000_000_000,
			Retries: 3,
		};
		expect(healthOf(application({}, [], { healthCheckSwarm: legacy }))).toEqual(
			legacy,
		);
		expect(
			healthOf(
				buildDatabaseSpec({
					...database(),
					healthCheckSwarm: { Test: ["echo", "ok"] },
				}),
			),
		).toEqual({ Test: ["echo", "ok"] });
	});
});

describe("stored health checks a save would change", () => {
	test("are sent as stored instead of failing the deploy", () => {
		for (const stored of [
			{ Test: ["CMD-SHELL", ""] },
			{ Test: ["NONE", "x"] },
			{ Test: ["CMD-SHELL", "curl", "-f", "x"], Retries: 3 },
		]) {
			expect(
				healthOf(application({}, [], { healthCheckSwarm: stored })),
			).toEqual(stored);
			expect(
				healthOf(
					buildDatabaseSpec({ ...database(), healthCheckSwarm: stored }),
				),
			).toEqual(stored);
		}
	});

	test("are named in the deploy log", () => {
		const warn = (Test: string[]) =>
			serviceDeployWarnings({
				healthCheckSwarm: { Test },
				shmSize: undefined,
				mounts: [],
			});
		expect(warn(["curl", "-f", "x"])).toEqual([
			expect.stringMatching(/^Docker does not run this health check/),
		]);
		expect(warn(["CMD-SHELL", ""])).toEqual([
			expect.stringMatching(/not valid now: CMD-SHELL health checks require/),
		]);
		expect(warn(["CMD-SHELL", "curl", "-f", "x"])).toEqual([
			expect.stringMatching(/changes it to \["CMD-SHELL","curl -f x"\]/),
		]);
		expect(warn(["CMD-SHELL", "curl -f x"])).toEqual([]);
	});
});

describe("shared memory mount", () => {
	test("the deploy log says when a user mount at /dev/shm wins", () => {
		expect(
			serviceDeployWarnings({
				healthCheckSwarm: undefined,
				shmSize: "1g",
				mounts: [
					{ type: "volume", volumeName: "shared", mountPath: "/dev/shm/" },
				],
			}),
		).toEqual([
			"Shared memory size 1g is not applied: the mount at /dev/shm/ provides /dev/shm.",
		]);
		expect(
			serviceDeployWarnings({
				healthCheckSwarm: undefined,
				shmSize: "1g",
				mounts: [{ type: "volume", volumeName: "data", mountPath: "/data" }],
			}),
		).toEqual([]);
		expect(
			serviceDeployWarnings({
				healthCheckSwarm: undefined,
				shmSize: "",
				mounts: [
					{ type: "volume", volumeName: "shared", mountPath: "/dev/shm" },
				],
			}),
		).toEqual([]);
	});

	test("mounts a 256m tmpfs at /dev/shm for an application", () => {
		const shm = mountsOf(application({ shmSize: "256m" })).find(
			(mount) => mount.Target === "/dev/shm",
		);
		expect(shm).toMatchObject({
			Type: "tmpfs",
			TmpfsOptions: { SizeBytes: 256 * 1024 * 1024, Mode: 0o1777 },
		});
	});

	test("leaves Docker's default /dev/shm when the setting is empty", () => {
		expect(
			mountsOf(application({})).some((mount) => mount.Target === "/dev/shm"),
		).toBe(false);
		expect(
			mountsOf(application({ shmSize: "  " })).some(
				(mount) => mount.Target === "/dev/shm",
			),
		).toBe(false);
	});

	test("keeps a user mount at /dev/shm instead of adding a second one", () => {
		const mounts = mountsOf(
			application({ shmSize: "1g" }, [
				{ type: "volume", volumeName: "shared-memory", mountPath: "/dev/shm" },
			]),
		).filter((mount) => mount.Target === "/dev/shm");
		expect(mounts).toEqual([
			{ Type: "volume", Source: "shared-memory", Target: "/dev/shm" },
		]);
		const slashed = mountsOf(
			application({ shmSize: "1g" }, [
				{
					type: "volume",
					volumeName: "shared-memory",
					mountPath: "/dev/shm/",
				},
			]),
		);
		expect(slashed.some((mount) => mount.Type === "tmpfs")).toBe(false);
		expect(slashed).toEqual([
			{ Type: "volume", Source: "shared-memory", Target: "/dev/shm/" },
		]);
	});

	test("rejects a size Docker would not understand", () => {
		expect(() => application({ shmSize: "12bytes" })).toThrow(/256m or 1g/);
	});

	test("mounts the same tmpfs on a database service", () => {
		const shm = mountsOf(buildDatabaseSpec(database("256m"))).find(
			(mount) => mount.Target === "/dev/shm",
		);
		expect(shm).toMatchObject({
			Type: "tmpfs",
			TmpfsOptions: { SizeBytes: 256 * 1024 * 1024 },
		});
		expect(
			mountsOf(buildDatabaseSpec(database())).some(
				(mount) => mount.Target === "/dev/shm",
			),
		).toBe(false);
	});
});
