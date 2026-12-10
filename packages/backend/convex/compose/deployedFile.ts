import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { type MutationCtx, type QueryCtx, query } from "../_generated/server";
import { loadCompose } from "./lib";

type DeployJob = Doc<"jobs"> & {
	spec: Extract<
		Doc<"jobs">["spec"],
		{ kind: "compose.deploy" | "compose.redeploy" }
	>;
};

const isComposeDeploy = (job: Doc<"jobs">): job is DeployJob =>
	job.spec.kind === "compose.deploy" || job.spec.kind === "compose.redeploy";

export const hashContent = async (content: string): Promise<string> => {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(content),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
};

const hashesRow = (ctx: QueryCtx, composeId: Id<"compose">) =>
	ctx.db
		.query("composeFileHashes")
		.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
		.unique();

const deployedRow = (ctx: QueryCtx, composeId: Id<"compose">) =>
	ctx.db
		.query("composeDeployedFiles")
		.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
		.unique();

const setHashes = async (
	ctx: MutationCtx,
	compose: Pick<Doc<"compose">, "_id" | "organizationId">,
	hashes: { saved?: string; deployed?: string | null },
) => {
	const row = await hashesRow(ctx, compose._id);
	const patch = {
		...(hashes.saved !== undefined ? { saved: hashes.saved } : {}),
		...(hashes.deployed !== undefined
			? { deployed: hashes.deployed ?? undefined }
			: {}),
	};
	if (row) {
		await ctx.db.patch("composeFileHashes", row._id, patch);
	} else {
		await ctx.db.insert("composeFileHashes", {
			organizationId: compose.organizationId,
			composeId: compose._id,
			...patch,
		});
	}
};

// Called by writeComposeFile for every save of the raw file.
export const recordSavedHash = async (
	ctx: MutationCtx,
	compose: Pick<Doc<"compose">, "_id" | "organizationId">,
	content: string,
) => {
	await setHashes(ctx, compose, { saved: await hashContent(content) });
};

// The agent reads the file right after it claims a deploy, so the file
// saved now is the one the job runs. Only one job of a compose group runs at
// a time: any other capture of the service is left over from a job that
// ended without settling (an expired lease) and goes.
export const captureComposeDeploy = async (
	ctx: MutationCtx,
	job: Doc<"jobs">,
) => {
	if (!isComposeDeploy(job)) return;
	const compose = await ctx.db.get("compose", job.spec.composeId);
	if (!compose) return;
	for (const stale of await ctx.db
		.query("composeDeployCaptures")
		.withIndex("by_composeId", (q) => q.eq("composeId", compose._id))
		.take(10)) {
		await ctx.db.delete("composeDeployCaptures", stale._id);
	}
	if (compose.sourceType !== "raw") {
		await ctx.db.insert("composeDeployCaptures", {
			organizationId: compose.organizationId,
			composeId: compose._id,
			jobId: job._id,
			sourceType: "git",
		});
		return;
	}
	const file = await ctx.db
		.query("composeFiles")
		.withIndex("by_composeId", (q) => q.eq("composeId", compose._id))
		.unique();
	const content = file?.content ?? "";
	await ctx.db.insert("composeDeployCaptures", {
		organizationId: compose.organizationId,
		composeId: compose._id,
		jobId: job._id,
		sourceType: "raw",
		content,
		contentHash: await hashContent(content),
	});
};

// When a deploy ends: a success makes its capture the deployed file, any
// other outcome drops it. A success without a raw capture (a repository's
// file, or a job claimed before captures existed) leaves the deployed raw
// file unknown.
export const settleComposeDeploy = async (
	ctx: MutationCtx,
	job: Doc<"jobs">,
	status: "succeeded" | "failed" | "cancelled",
) => {
	if (!isComposeDeploy(job)) return;
	const capture = await ctx.db
		.query("composeDeployCaptures")
		.withIndex("by_jobId", (q) => q.eq("jobId", job._id))
		.unique();
	if (capture) await ctx.db.delete("composeDeployCaptures", capture._id);
	if (status !== "succeeded") return;
	const compose = await ctx.db.get("compose", job.spec.composeId);
	if (!compose) return;
	const deployed = await deployedRow(ctx, compose._id);
	if (
		capture?.sourceType !== "raw" ||
		capture.content === undefined ||
		capture.contentHash === undefined
	) {
		if (deployed) await ctx.db.delete("composeDeployedFiles", deployed._id);
		await setHashes(ctx, compose, { deployed: null });
		return;
	}
	const row = {
		content: capture.content,
		contentHash: capture.contentHash,
		jobId: job._id,
		deployedAt: Date.now(),
	};
	if (deployed) {
		await ctx.db.patch("composeDeployedFiles", deployed._id, row);
	} else {
		await ctx.db.insert("composeDeployedFiles", {
			organizationId: compose.organizationId,
			composeId: compose._id,
			...row,
		});
	}
	// Files saved before hashes were kept have none yet.
	const hashes = await hashesRow(ctx, compose._id);
	const saved =
		hashes?.saved ??
		(await hashContent(
			(
				await ctx.db
					.query("composeFiles")
					.withIndex("by_composeId", (q) => q.eq("composeId", compose._id))
					.unique()
			)?.content ?? "",
		));
	await setHashes(ctx, compose, { saved, deployed: capture.contentHash });
};

export const removeDeployedFile = async (
	ctx: MutationCtx,
	composeId: Id<"compose">,
) => {
	const deployed = await deployedRow(ctx, composeId);
	if (deployed) await ctx.db.delete("composeDeployedFiles", deployed._id);
	const hashes = await hashesRow(ctx, composeId);
	if (hashes) await ctx.db.delete("composeFileHashes", hashes._id);
	for (const capture of await ctx.db
		.query("composeDeployCaptures")
		.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
		.take(10)) {
		await ctx.db.delete("composeDeployCaptures", capture._id);
	}
};

// Whether the saved raw file is the deployed one, from the hashes alone.
export const savedFileIsDeployed = async (
	ctx: QueryCtx,
	composeId: Id<"compose">,
): Promise<boolean> => {
	const hashes = await hashesRow(ctx, composeId);
	return (
		hashes?.saved !== undefined &&
		hashes.deployed !== undefined &&
		hashes.saved === hashes.deployed
	);
};

// Whether the deployed raw file is known: a raw service deployed since
// captures were kept.
export const deployedFileKnown = async (
	ctx: QueryCtx,
	compose: Pick<Doc<"compose">, "_id" | "sourceType">,
): Promise<boolean> =>
	compose.sourceType === "raw" &&
	(await hashesRow(ctx, compose._id))?.deployed !== undefined;

export const readDeployedFile = (ctx: QueryCtx, composeId: Id<"compose">) =>
	deployedRow(ctx, composeId);

// The deployed and the saved raw file, for the "View changes" dialog.
export const get = query({
	args: { composeId: v.id("compose") },
	handler: async (ctx, { composeId }) => {
		const { compose } = await loadCompose(ctx, composeId, "service", "read");
		if (compose.sourceType !== "raw") return { state: "git" as const };
		const saved =
			(
				await ctx.db
					.query("composeFiles")
					.withIndex("by_composeId", (q) => q.eq("composeId", composeId))
					.unique()
			)?.content ?? "";
		const deployed = await deployedRow(ctx, composeId);
		if (!deployed) return { state: "unknown" as const, saved };
		return {
			state: "known" as const,
			saved,
			deployed: deployed.content,
			deployedAt: deployed.deployedAt,
		};
	},
});
