import { afterEach, describe, expect, test, vi } from "vitest";
import type { JobTarget } from "../handlers/types";

vi.mock("./ssh", () => ({
	SshHost: {
		connect: async () => ({ kind: "ssh", close: () => {} }),
	},
}));

const { CONNECT_HOOK_RETRY_MS, setFirstConnectHook, withHost } = await import(
	"./index"
);

const server = (serverId: string) =>
	({ type: "ssh", serverId }) as unknown as JobTarget;

afterEach(() => {
	vi.useRealTimers();
});

describe("the first-connect hook", () => {
	test("a server it finished for is not asked again", async () => {
		const calls: string[] = [];
		setFirstConnectHook(async (_host, serverId) => {
			calls.push(serverId);
			return "done";
		});
		for (let i = 0; i < 3; i++) {
			await withHost(server("done-1"), undefined, async () => {});
		}
		expect(calls).toEqual(["done-1"]);
	});

	test("one that asks for a retry runs again an hour later, not before", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-02T10:00:00Z"));
		const outcomes: ("done" | "retry")[] = ["retry", "done"];
		const calls: number[] = [];
		setFirstConnectHook(async () => {
			calls.push(Date.now());
			return outcomes.shift() ?? "done";
		});
		const job = () => withHost(server("retry-1"), undefined, async () => {});
		await job();
		vi.setSystemTime(Date.now() + CONNECT_HOOK_RETRY_MS - 1);
		await job();
		expect(calls).toHaveLength(1);
		vi.setSystemTime(Date.now() + 1);
		await job();
		expect(calls).toHaveLength(2);
		vi.setSystemTime(Date.now() + 2 * CONNECT_HOOK_RETRY_MS);
		await job();
		expect(calls).toHaveLength(2);
	});

	test("a hook that never answers is not waited for past the job's cancel", async () => {
		setFirstConnectHook(() => new Promise(() => {}));
		const controller = new AbortController();
		const ran: string[] = [];
		const job = withHost(server("stuck-1"), controller.signal, async () => {
			ran.push("job");
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(ran).toEqual([]);
		controller.abort();
		await job;
		expect(ran).toEqual(["job"]);
	});

	test("a hook that throws is retried later too", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-02T10:00:00Z"));
		let calls = 0;
		setFirstConnectHook(async () => {
			calls++;
			throw new Error("Docker is not running");
		});
		await withHost(server("throws-1"), undefined, async () => {});
		await withHost(server("throws-1"), undefined, async () => {});
		expect(calls).toBe(1);
		vi.setSystemTime(Date.now() + CONNECT_HOOK_RETRY_MS);
		await withHost(server("throws-1"), undefined, async () => {});
		expect(calls).toBe(2);
	});
});
