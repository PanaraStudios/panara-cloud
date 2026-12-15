import { describe, expect, test, vi } from "vitest";
import type { Host } from "../host";
import type { JobContext } from "./types";

const deployDatabase = vi.fn(async (..._args: unknown[]) => {});
const runDeployment = vi.fn(async (..._args: unknown[]) => ({
	imageRef: "nginx:alpine",
}));

vi.mock("../host", async (importOriginal) => ({
	...(await importOriginal<typeof import("../host")>()),
	withHost: async (
		_target: unknown,
		_signal: unknown,
		fn: (host: Host) => Promise<unknown>,
	) => fn({} as Host),
}));
vi.mock("../databases/service", async (importOriginal) => ({
	...(await importOriginal<typeof import("../databases/service")>()),
	deployDatabase,
}));
vi.mock("../applications/deploy", async (importOriginal) => ({
	...(await importOriginal<typeof import("../applications/deploy")>()),
	runDeployment,
}));

const { deployApplication } = await import("./applications/deploy");
const { deploy: deployDatabaseJob } = await import("./databases/service");

const jobContext = (kind: string, context: Record<string, unknown>) =>
	({
		claim: { jobId: "job", leaseId: "lease", spec: { kind, trusted: true } },
		signal: new AbortController().signal,
		getTarget: async () => ({ type: "local" }),
		log: { line: () => {}, append: () => {} },
		convex: { query: async () => context, mutation: async () => {} },
	}) as unknown as JobContext;

const application = {
	mode: "deploy",
	name: "Web",
	appName: "web-abc",
	sameHost: true,
	env: {
		env: "",
		buildArgs: "",
		buildSecrets: "",
		projectEnv: "",
		environmentEnv: "",
	},
	service: { swarm: {}, mounts: [] },
	target: { kind: "application", id: "a1" },
};
const database = {
	engine: "postgres",
	appName: "pg-abc",
	deploy: { env: "", projectEnv: "", environmentEnv: "" },
};

const applicationTrust = async (context: Record<string, unknown>) => {
	runDeployment.mockClear();
	await deployApplication(jobContext("application.deploy", context));
	return (runDeployment.mock.calls[0]?.[0] as { trusted: boolean }).trusted;
};
const databaseTrust = async (context: Record<string, unknown>) => {
	deployDatabase.mockClear();
	await deployDatabaseJob(jobContext("databases.deploy", context));
	return (deployDatabase.mock.calls[0]?.[2] as { trusted: boolean }).trusted;
};

// The claim says what held when the job was taken; the settings are read
// afterwards and come with the backend's answer for exactly those settings.
describe("a job claimed as trusted runs the settings it reads afterwards", () => {
	test("as untrusted when the read says so", async () => {
		expect(await applicationTrust({ ...application, trusted: false })).toBe(
			false,
		);
		expect(await databaseTrust({ ...database, trusted: false })).toBe(false);
	});

	test("as trusted when the read agrees", async () => {
		expect(await applicationTrust({ ...application, trusted: true })).toBe(
			true,
		);
		expect(await databaseTrust({ ...database, trusted: true })).toBe(true);
	});

	test("by the claim's answer when an older backend sends none", async () => {
		expect(await applicationTrust(application)).toBe(true);
		expect(await databaseTrust(database)).toBe(true);
	});
});

// The settings can be saved again while the build runs; the rollback is of
// what this deploy read.
describe("the rollback a deploy records", () => {
	const recorded = async (rollback: Record<string, unknown>) => {
		runDeployment.mockClear();
		const action = vi.fn(async (..._args: unknown[]) => ({ prune: [] }));
		const ctx = jobContext("application.deploy", { ...application, rollback });
		Object.assign(ctx.convex, { action });
		await deployApplication(ctx);
		const deps = runDeployment.mock.calls[0]?.[2] as {
			recordRollback: (input: {
				version: number;
				image: string;
				localTag: string;
			}) => Promise<unknown>;
		};
		await deps.recordRollback({
			version: 3,
			image: "web-abc:v3",
			localTag: "web-abc:v3",
		});
		return action.mock.calls[0]?.[1];
	};
	const report = {
		jobId: "job",
		leaseId: "lease",
		version: 3,
		image: "web-abc:v3",
		localTag: "web-abc:v3",
	};

	test("carries the snapshot that came with the deploy's settings", async () => {
		expect(
			await recorded({ keep: 2, nextVersion: 3, snapshot: '{"env":"A=1"}' }),
		).toEqual({ ...report, snapshot: '{"env":"A=1"}' });
	});

	test("carries none against an older backend, which accepts none", async () => {
		expect(await recorded({ keep: 2, nextVersion: 3 })).toEqual(report);
	});
});
