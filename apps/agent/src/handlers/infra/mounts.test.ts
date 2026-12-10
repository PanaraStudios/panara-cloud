import { describe, expect, test, vi } from "vitest";
import type { Host } from "../../host";
import type { JobContext } from "../types";

// A tenant's own server that takes the command and never answers it.
const stuck = { exec: () => new Promise(() => {}) } as unknown as Host;

vi.mock("../../host", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../host")>()),
	withHost: async (
		_target: unknown,
		_signal: unknown,
		fn: (host: Host) => Promise<unknown>,
	) => fn(stuck),
}));

const { readMountFile } = await import("./mounts");

describe("reading a mount file from a server that never answers", () => {
	test("ends when the job is cancelled", async () => {
		const controller = new AbortController();
		const reported: unknown[] = [];
		const ctx = {
			claim: {
				jobId: "job",
				leaseId: "lease",
				spec: { kind: "infra.readMountFile" },
			},
			signal: controller.signal,
			getTarget: async () => ({ type: "ssh", serverId: "s1" }),
			log: { line: () => {} },
			convex: {
				query: async () => ({
					base: "applications",
					appName: "app-test",
					filePath: "config.yml",
				}),
				mutation: async (_ref: unknown, args: unknown) => {
					reported.push(args);
				},
			},
		} as unknown as JobContext;
		const running = readMountFile(ctx);
		await new Promise((resolve) => setTimeout(resolve, 20));
		controller.abort();
		await expect(running).rejects.toThrow("Cancelled");
		expect(reported).toEqual([
			{ jobId: "job", leaseId: "lease", result: undefined, error: "Cancelled" },
		]);
	});
});
