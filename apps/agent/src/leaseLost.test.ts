import { describe, expect, it } from "vitest";
import { LeaseLost, untilLeaseLost } from "./leaseLost";

describe("untilLeaseLost", () => {
	it("stops waiting for a handler that never returns once the lease is gone", async () => {
		const handler = untilLeaseLost(new Promise<string>(() => {}), 20);
		const first = await Promise.race([
			handler.done.then(() => "settled"),
			new Promise((resolve) => setTimeout(() => resolve("waiting"), 60)),
		]);
		expect(first).toBe("waiting");
		handler.lose();
		await expect(handler.done).rejects.toBeInstanceOf(LeaseLost);
	});

	it("ends as the handler does when it stops within the grace period", async () => {
		let fail!: (error: Error) => void;
		const handler = untilLeaseLost(
			new Promise<string>((_, reject) => {
				fail = reject;
			}),
			10_000,
		);
		handler.lose();
		fail(new Error("Cancelled"));
		await expect(handler.done).rejects.toThrow("Cancelled");
	});

	it("returns the handler's result when the lease is kept", async () => {
		const handler = untilLeaseLost(Promise.resolve("done"), 20);
		expect(await handler.done).toBe("done");
	});
});
