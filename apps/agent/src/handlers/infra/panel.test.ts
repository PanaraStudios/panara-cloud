import { type FunctionReference, getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { JobContext } from "../types";
import { panelAction } from "./panel";

const context = () => {
	const mutation = vi.fn(
		async (
			_ref: FunctionReference<"mutation">,
			_args: Record<string, unknown>,
		) => {},
	);
	const ctx = {
		claim: {
			jobId: "job",
			leaseId: "lease",
			spec: { kind: "infra.panelAction", action: { type: "checkUpdate" } },
		},
		signal: new AbortController().signal,
		getTarget: async () => ({ type: "local" }),
		log: { line: vi.fn() },
		convex: { mutation },
	} as unknown as JobContext;
	return { ctx, mutation };
};

beforeEach(() => {
	vi.stubEnv(
		"PANARA_CLOUD_IMAGES",
		"web=ghcr.io/panarastudios/panara-cloud-web",
	);
	vi.stubEnv("PANARA_CLOUD_VERSION", "0.1.10");
	vi.stubEnv("PANARA_CLOUD_RELEASE_TAG", "latest");
	vi.stubEnv(
		"PANARA_CLOUD_VERSION_URL",
		"https://version.example.test/version",
	);
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async (url: string) =>
				new Response(
					url.includes("raw.githubusercontent.com")
						? "## 0.1.11\n\n### Fixed\n\n- Release notes.\n"
						: "0.1.11",
				),
		),
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("the panel update check job", () => {
	test("stores notes separately while keeping the rollback-compatible operation result", async () => {
		const { ctx, mutation } = context();
		await expect(panelAction(ctx)).resolves.toEqual({ kind: "none" });
		const recorded = mutation.mock.calls.find(
			([ref]) => getFunctionName(ref) === "updates:record",
		);
		expect(recorded?.[1].releaseNotes).toContain("Release notes.");
		const reported = mutation.mock.calls.find(
			([ref]) => getFunctionName(ref) === "infra/agent:reportOpResult",
		);
		expect(JSON.parse(reported?.[1].result as string)).toEqual({
			currentVersion: "0.1.10",
			releaseTag: "latest",
			latestVersion: "0.1.11",
			updateAvailable: true,
		});
	});

	test("persists configuration failures as the latest check error", async () => {
		vi.stubEnv("PANARA_CLOUD_IMAGES", "invalid");
		const { ctx, mutation } = context();
		await expect(panelAction(ctx)).rejects.toThrow(
			"Invalid PANARA_CLOUD_IMAGES",
		);
		const recorded = mutation.mock.calls.find(
			([ref]) => getFunctionName(ref) === "updates:record",
		);
		expect(recorded?.[1].error).toContain("Invalid PANARA_CLOUD_IMAGES");
	});

	test("does not claim success when the latest check could not be stored", async () => {
		const { ctx, mutation } = context();
		mutation.mockRejectedValueOnce(new Error("storage unavailable"));
		await expect(panelAction(ctx)).rejects.toThrow("storage unavailable");
	});
});
