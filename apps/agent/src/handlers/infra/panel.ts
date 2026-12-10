import { api } from "@panara-cloud/backend/api";
import {
	checkDeadline,
	checkForUpdate,
	detectPublicIp,
	readPanelConfig,
	readPanelStatus,
	reloadPanel,
	setPanelPort,
	updatePanel,
} from "../../infra/panel";
import { fetchReleaseNotes } from "../../infra/releaseNotes";
import { setupScript } from "../../infra/setup";
import type { JobContext, JobResult } from "../types";
import {
	errorMessage,
	leaseArgs,
	refreshSnapshot,
	reportOpResult,
	specOf,
	withJobHost,
	withQuickJobHost,
} from "./common";

const recordCheck = async (
	ctx: JobContext,
	host: Parameters<typeof checkForUpdate>[0],
) => {
	// One deadline for the version lookup and the release notes together.
	const deadline = checkDeadline();
	try {
		const data = await checkForUpdate(host, readPanelConfig(), fetch, {
			deadline,
		});
		const notes =
			data.updateAvailable && data.latestVersion
				? await fetchReleaseNotes(
						data.currentVersion,
						data.latestVersion,
						fetch,
						deadline,
					).catch(() => null)
				: null;
		await ctx.convex.mutation(api.updates.record, {
			...leaseArgs(ctx),
			currentVersion: data.currentVersion,
			releaseTag: data.releaseTag,
			latestVersion: data.latestVersion,
			updateAvailable: data.updateAvailable,
			releaseNotes: notes,
		});
		return data;
	} catch (error) {
		await ctx.convex
			.mutation(api.updates.record, {
				...leaseArgs(ctx),
				error: errorMessage(error),
			})
			.catch(() => {});
		throw error;
	}
};

const withOpResult = async (
	ctx: JobContext,
	run: () => Promise<unknown>,
): Promise<JobResult> => {
	try {
		await reportOpResult(ctx, (await run()) ?? null);
	} catch (error) {
		await reportOpResult(ctx, undefined, errorMessage(error)).catch(() => {});
		throw error;
	}
	return { kind: "none" };
};

export const panelAction = async (ctx: JobContext): Promise<JobResult> => {
	const { action } = specOf(ctx, "infra.panelAction");
	const log = (line: string) => ctx.log.line(line);
	return withOpResult(ctx, () =>
		withJobHost(ctx, async (host) => {
			if (action.type === "checkUpdate") return recordCheck(ctx, host);
			const config = readPanelConfig();
			switch (action.type) {
				case "reload":
					await reloadPanel(host, config, log);
					return true;
				case "update":
					return updatePanel(host, config, log);
				case "setPanelPort":
					log(
						`${action.enabled ? "Publishing" : "Unpublishing"} port ${config.panelPort}`,
					);
					await setPanelPort(host, config, action.enabled);
					await refreshSnapshot(ctx, "panel", () =>
						readPanelStatus(host, config),
					);
					return true;
			}
		}),
	);
};

export const publicIp = async (ctx: JobContext): Promise<JobResult> => {
	specOf(ctx, "infra.publicIp");
	const ip = await withQuickJobHost(ctx, (host) => detectPublicIp(host));
	ctx.log.line(ip ? `Public IP: ${ip}` : "Could not detect the public IP");
	await ctx.convex.mutation(api.infra.agent.reportPublicIp, {
		...leaseArgs(ctx),
		ip,
	});
	return { kind: "none" };
};

// Builds the script without touching the host.
export const defaultSetupScript = async (
	ctx: JobContext,
): Promise<JobResult> => {
	specOf(ctx, "infra.setupScript");
	return withOpResult(ctx, async () => {
		const context = await ctx.convex.query(
			api.infra.agent.getSetupScriptContext,
			leaseArgs(ctx),
		);
		return setupScript({
			...context,
			swarmPublic: process.env.PANARA_CLOUD_SWARM_PUBLIC === "1",
		});
	});
};
