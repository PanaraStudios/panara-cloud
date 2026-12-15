import { MAX_CHANGELOG_CHARS } from "@panara-cloud/backend/changelog";
import { describe, expect, test, vi } from "vitest";
import { fetchReleaseNotes } from "./releaseNotes";

const CHANGELOG = `# Changelog

## 0.1.11 - 2026-12-03

### Added

- What's new.

## 0.1.10 - 2026-12-02

### Fixed

- Older.
`;

const asFetch = (fn: (url: string, init?: RequestInit) => Promise<Response>) =>
	fn as unknown as typeof fetch;

describe("release notes", () => {
	test("takes the versions between the running one and the latest", async () => {
		const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
			expect(url).toBe(
				"https://raw.githubusercontent.com/PanaraStudios/panara-cloud/v0.1.11/CHANGELOG.md",
			);
			// A redirect is an error, not followed off GitHub, and the request
			// can be stopped.
			expect(init?.redirect).toBe("error");
			expect(init?.signal).toBeInstanceOf(AbortSignal);
			expect(init?.signal?.aborted).toBe(false);
			return new Response(CHANGELOG);
		});
		const notes = await fetchReleaseNotes("0.1.10", "0.1.11", asFetch(fetchFn));
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(notes).toContain("## 0.1.11");
		expect(notes).toContain("What's new");
		expect(notes).not.toContain("0.1.10");
	});

	test("stops reading an oversized chunked response and tolerates a broken stream", async () => {
		const cancel = vi.fn();
		const body = new ReadableStream({
			start(controller) {
				controller.enqueue(new Uint8Array(MAX_CHANGELOG_CHARS + 1));
			},
			cancel,
		});
		await expect(
			fetchReleaseNotes(
				"0.1.10",
				"0.1.11",
				asFetch(async () => new Response(body)),
			),
		).resolves.toBeNull();
		expect(cancel).toHaveBeenCalled();
		const broken = new ReadableStream({
			start(controller) {
				controller.error(new Error("connection lost"));
			},
		});
		await expect(
			fetchReleaseNotes(
				"0.1.10",
				"0.1.11",
				asFetch(async () => new Response(broken)),
			),
		).resolves.toBeNull();
	});

	test("a stalled download gives up at the check's deadline", async () => {
		const stalled = asFetch(
			async () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode("## 0.1.11\n"));
						},
					}),
				),
		);
		const started = Date.now();
		await expect(
			fetchReleaseNotes("0.1.10", "0.1.11", stalled, AbortSignal.timeout(50)),
		).resolves.toBeNull();
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	test("a moving channel, a failed fetch, a redirect, and an oversized body yield nothing", async () => {
		const fetchFn = vi.fn();
		await expect(
			fetchReleaseNotes("0.1.10", "canary", asFetch(fetchFn)),
		).resolves.toBeNull();
		expect(fetchFn).not.toHaveBeenCalled();

		await expect(
			fetchReleaseNotes(
				"0.1.10",
				"0.1.11",
				asFetch(async () => new Response("no", { status: 404 })),
			),
		).resolves.toBeNull();

		const redirected = new Response(CHANGELOG);
		Object.defineProperty(redirected, "url", {
			value: "https://evil.example/CHANGELOG.md",
		});
		await expect(
			fetchReleaseNotes(
				"0.1.10",
				"0.1.11",
				asFetch(async () => redirected),
			),
		).resolves.toBeNull();

		await expect(
			fetchReleaseNotes(
				"0.1.10",
				"0.1.11",
				asFetch(
					async () =>
						new Response(CHANGELOG, {
							headers: { "content-length": "9999999" },
						}),
				),
			),
		).resolves.toBeNull();

		await expect(
			fetchReleaseNotes(
				"0.1.10",
				"0.1.11",
				asFetch(async () => {
					throw new Error("offline");
				}),
			),
		).resolves.toBeNull();
	});
});
