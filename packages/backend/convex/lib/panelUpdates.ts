import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { LOCAL_PARTITION } from "../tables/core";

// The instance's update state (tables/updates.ts), shared by updates.ts and
// the panel actions in infra/panel.ts.

export const PANEL_GROUP = `panel:${LOCAL_PARTITION}`;

type PanelUpdates = Doc<"panelUpdates">;
type Fields = Partial<Omit<PanelUpdates, "_id" | "_creationTime" | "key">>;

export const instanceRow = (ctx: QueryCtx) =>
	ctx.db
		.query("panelUpdates")
		.withIndex("by_key", (q) => q.eq("key", "instance"))
		.unique();

// Patches the row, creating it (automatic checks on) when there is none.
// An undefined field is removed, as with ctx.db.patch.
export const patchInstance = async (ctx: MutationCtx, fields: Fields) => {
	const row = await instanceRow(ctx);
	if (row) {
		await ctx.db.patch("panelUpdates", row._id, fields);
		return;
	}
	const defined = Object.fromEntries(
		Object.entries(fields).filter(([, value]) => value !== undefined),
	) as Fields;
	await ctx.db.insert("panelUpdates", {
		key: "instance",
		autoCheck: true,
		...defined,
	});
};

const PENDING = ["queued", "running"] as const;
// Checks queued before lastCheckJobId was recorded are found by a short scan
// of the panel group's waiting and running actions.
const PENDING_SCAN = 20;

const isCheck = (job: Doc<"jobs">) =>
	job.spec.kind === "infra.panelAction" &&
	job.spec.action.type === "checkUpdate";

// The update check that is queued or running, if any.
export const pendingCheck = async (
	ctx: QueryCtx,
	row: PanelUpdates | null,
): Promise<Doc<"jobs"> | null> => {
	if (row?.lastCheckJobId) {
		const job = await ctx.db.get("jobs", row.lastCheckJobId);
		if (job && (PENDING as readonly string[]).includes(job.status)) return job;
	}
	for (const status of PENDING) {
		const jobs = await ctx.db
			.query("jobs")
			.withIndex("by_group_and_kind_and_status", (q) =>
				q
					.eq("group", PANEL_GROUP)
					.eq("spec.kind", "infra.panelAction")
					.eq("status", status),
			)
			.take(PENDING_SCAN);
		const check = jobs.find(isCheck);
		if (check) return check;
	}
	return null;
};

// When the newest check was asked for or finished, whichever is later.
export const lastCheckAt = async (
	ctx: QueryCtx,
	row: PanelUpdates | null,
): Promise<number | null> => {
	const job = row?.lastCheckJobId
		? await ctx.db.get("jobs", row.lastCheckJobId)
		: null;
	const times = [row?.checkedAt, job?._creationTime].filter(
		(time): time is number => time !== undefined,
	);
	return times.length > 0 ? Math.max(...times) : null;
};

export const noteCheckQueued = (ctx: MutationCtx, jobId: Id<"jobs">) =>
	patchInstance(ctx, { lastCheckJobId: jobId });

export const noteUpdateQueued = (ctx: MutationCtx, jobId: Id<"jobs">) =>
	patchInstance(ctx, { lastUpdateJobId: jobId });
