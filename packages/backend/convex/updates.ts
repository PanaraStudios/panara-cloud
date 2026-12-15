import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
	internalMutation,
	type MutationCtx,
	mutation,
	type QueryCtx,
	query,
} from "./_generated/server";
import { getRootOrganizationId, requireInstanceAdmin } from "./infra/access";
import { requireUserId } from "./lib/access";
import { requireAgent } from "./lib/agentAuth";
import {
	compareSemver,
	limitNotes,
	MAX_CHANGELOG_CHARS,
	parseSemver,
	releaseNotesBetween,
} from "./lib/changelog";
import { enqueueJob } from "./lib/jobs";
import { requireLease } from "./lib/lease";
import {
	instanceRow,
	lastCheckAt,
	noteCheckQueued,
	PANEL_GROUP,
	patchInstance,
	pendingCheck,
} from "./lib/panelUpdates";
import { LOCAL_PARTITION } from "./tables/core";

const VERSION_MAX = 128;
const ERROR_MAX = 2_000;
// The check on agent start is skipped when a check was asked for or
// finished this recently, so an agent that keeps restarting does not ask
// the registry and GitHub on every start.
export const START_CHECK_RECENT_MS = 60 * 60 * 1000;

const normalizeVersion = (version: string) => version.trim().replace(/^v/, "");

const clip = (value: string | null | undefined, max: number) => {
	const text = value?.trim();
	if (!text) return undefined;
	return text.slice(0, max);
};

// Whether the last check's "available" still holds for the version running
// now. A semver latest that the running version has reached is not
// available any more, whatever the check said.
const stillAvailable = (
	row: Pick<Doc<"panelUpdates">, "updateAvailable" | "latestVersion">,
	running: string | null,
) => {
	if (row.updateAvailable !== true) return false;
	if (!running || !row.latestVersion) return true;
	if (!parseSemver(row.latestVersion) || !parseSemver(running)) return true;
	return compareSemver(row.latestVersion, running) > 0;
};

// Called by agent.hello on every agent start. A start with a version other
// than the one recorded before is an update (or a rollback): it records the
// earlier version and the time for the "Updated to" notice, and drops an
// "update available" the new version has reached. A start that only repeats
// the version writes nothing.
// The first start with no version recorded is either a fresh install or an
// update from a release before this table existed (0.1.10 and older): it
// counts as a change from an unknown version. The notice only goes to
// accounts older than the change, and a fresh install has none yet.
// previousVersion of the first start: whatever ran before was not recorded.
const UNKNOWN_PREVIOUS_VERSION = "unknown";

export const reportRunningVersion = async (
	ctx: MutationCtx,
	version: string,
) => {
	const runningVersion = normalizeVersion(version).slice(0, VERSION_MAX);
	if (!runningVersion) return;
	const row = await instanceRow(ctx);
	const before = row?.runningVersion;
	if (before === runningVersion) return;
	if (!row || !before) {
		await patchInstance(ctx, {
			runningVersion,
			previousVersion: UNKNOWN_PREVIOUS_VERSION,
			versionChangedAt: Date.now(),
		});
		return;
	}
	// A moving channel (latest is not x.y.z) was compared by digest: a new
	// version running means that image was installed.
	const reached = row.latestVersion
		? !parseSemver(row.latestVersion) || !stillAvailable(row, runningVersion)
		: false;
	await patchInstance(ctx, {
		runningVersion,
		previousVersion: before,
		versionChangedAt: Date.now(),
		...(reached ? { updateAvailable: false, releaseNotes: undefined } : {}),
	});
};

// No row means the check is on. It only looks; it never installs.
const autoCheckEnabled = async (ctx: QueryCtx) =>
	(await instanceRow(ctx))?.autoCheck !== false;

// Queues the check job unless automatic checks are off, the instance has no
// root organization yet, a check is already queued or running, or (with
// `recentMs`) a check was asked for or finished within that time. The manual
// check does not call this, so it still runs when the setting is off.
export const enqueueAutomaticCheck = async (
	ctx: MutationCtx,
	options: { recentMs?: number } = {},
): Promise<Id<"jobs"> | null> => {
	if (!(await autoCheckEnabled(ctx))) return null;
	const organizationId = await getRootOrganizationId(ctx);
	if (!organizationId) return null;
	const row = await instanceRow(ctx);
	if (await pendingCheck(ctx, row)) return null;
	if (options.recentMs !== undefined) {
		const last = await lastCheckAt(ctx, row);
		if (last !== null && Date.now() - last < options.recentMs) return null;
	}
	const jobId = await enqueueJob(ctx, {
		organizationId,
		partition: LOCAL_PARTITION,
		group: PANEL_GROUP,
		spec: { kind: "infra.panelAction", action: { type: "checkUpdate" } },
		idempotent: true,
		maxAttempts: 1,
	});
	await ctx.db.insert("infraOps", {
		organizationId,
		jobId,
		restricted: true,
	});
	await noteCheckQueued(ctx, jobId);
	return jobId;
};

const notesFor = (
	raw: string | null | undefined,
	current: string | undefined,
	latest: string | undefined,
) => {
	if (!raw || !current || !latest) return undefined;
	const notes = limitNotes(
		releaseNotesBetween(raw.slice(0, MAX_CHANGELOG_CHARS), current, latest),
	);
	return notes || undefined;
};

const isDowngrade = (running: string, previous: string) =>
	parseSemver(running) !== null &&
	parseSemver(previous) !== null &&
	compareSemver(running, previous) < 0;

// "Updated to X": only after a real change of the running version (not on a
// fresh install), not after a rollback to an older release, not once the
// user dismissed it for this version, and only for accounts that existed
// before the change (someone invited afterwards never saw the old version).
const noticeFor = async (
	ctx: QueryCtx,
	userId: string,
	row: Doc<"panelUpdates"> | null,
) => {
	if (
		!row?.runningVersion ||
		!row.previousVersion ||
		row.versionChangedAt === undefined ||
		row.previousVersion === row.runningVersion ||
		isDowngrade(row.runningVersion, row.previousVersion)
	) {
		return false;
	}
	const notice = await ctx.db
		.query("updateNotices")
		.withIndex("by_userId", (q) => q.eq("userId", userId))
		.unique();
	if (notice && normalizeVersion(notice.seenVersion) === row.runningVersion) {
		return false;
	}
	const createdAt = await ctx.runQuery(components.betterAuth.users.createdAt, {
		userId,
	});
	return createdAt !== null && createdAt < row.versionChangedAt;
};

export const view = query({
	args: {},
	handler: async (ctx) => {
		const userId = await requireUserId(ctx);
		const row = await instanceRow(ctx);
		const version = row?.runningVersion ?? row?.currentVersion ?? null;
		const showNotice = await noticeFor(ctx, userId, row);
		const admin = await requireInstanceAdmin(ctx).then(
			() => true,
			() => false,
		);
		if (!admin) return { version, showNotice, update: null };
		return {
			version,
			showNotice,
			update: {
				autoCheck: row?.autoCheck !== false,
				currentVersion: row?.currentVersion ?? null,
				releaseTag: row?.releaseTag ?? null,
				latestVersion: row?.latestVersion ?? null,
				updateAvailable: row ? stillAvailable(row, version) : false,
				checkedAt: row?.checkedAt ?? null,
				checking: (await pendingCheck(ctx, row)) !== null,
				error: row?.error ?? null,
				releaseNotes: row?.releaseNotes ?? null,
			},
		};
	},
});

export const setAutoCheck = mutation({
	args: { enabled: v.boolean() },
	handler: async (ctx, { enabled }) => {
		// A browser setting: an API key is refused even from the root
		// organization (platform/lib/apiPolicy.ts denies it at the gateway too).
		await requireUserId(ctx);
		// An instance setting: asks under the root organization's setting.
		await requireInstanceAdmin(ctx, {
			change: `automatic update checks turned ${enabled ? "on" : "off"}`,
		});
		await patchInstance(ctx, { autoCheck: enabled });
	},
});

export const dismissNotice = mutation({
	args: {},
	handler: async (ctx) => {
		const userId = await requireUserId(ctx);
		const version = (await instanceRow(ctx))?.runningVersion;
		if (!version) return;
		const existing = await ctx.db
			.query("updateNotices")
			.withIndex("by_userId", (q) => q.eq("userId", userId))
			.unique();
		const fields = { seenVersion: version, dismissedAt: Date.now() };
		if (existing) {
			await ctx.db.patch("updateNotices", existing._id, fields);
			return;
		}
		await ctx.db.insert("updateNotices", { userId, ...fields });
	},
});

// Agent start: one check, unless one ran or was asked for in the last hour.
export const ensureCheck = mutation({
	args: {},
	handler: async (ctx) => {
		await requireAgent(ctx);
		return await enqueueAutomaticCheck(ctx, {
			recentMs: START_CHECK_RECENT_MS,
		});
	},
});

// The check job writes its outcome here. The job result itself stays the
// four version fields in infraOps, so a rollback still accepts that row.
export const record = mutation({
	args: {
		jobId: v.id("jobs"),
		leaseId: v.string(),
		currentVersion: v.optional(v.string()),
		releaseTag: v.optional(v.string()),
		latestVersion: v.optional(v.union(v.string(), v.null())),
		updateAvailable: v.optional(v.boolean()),
		releaseNotes: v.optional(v.union(v.string(), v.null())),
		error: v.optional(v.string()),
	},
	handler: async (ctx, args) => {
		const { job } = await requireLease(ctx, args.jobId, args.leaseId);
		if (
			job.spec.kind !== "infra.panelAction" ||
			job.spec.action.type !== "checkUpdate"
		) {
			throw new ConvexError("Not an update check");
		}
		const now = Date.now();
		if (args.error !== undefined) {
			// A failed check keeps the last known versions and notes.
			await patchInstance(ctx, {
				error: args.error.slice(0, ERROR_MAX),
				checkedAt: now,
			});
			return;
		}
		const currentVersion = clip(args.currentVersion, VERSION_MAX);
		const latestVersion = clip(args.latestVersion, VERSION_MAX);
		const releaseTag = clip(args.releaseTag, VERSION_MAX);
		// Undefined removes the field: no error, and no versions or notes left
		// over from an earlier check.
		await patchInstance(ctx, {
			updateAvailable: args.updateAvailable === true,
			checkedAt: now,
			currentVersion,
			releaseTag,
			latestVersion,
			releaseNotes: notesFor(args.releaseNotes, currentVersion, latestVersion),
			error: undefined,
		});
	},
});

export const enqueueAutomatic = internalMutation({
	args: {},
	handler: async (ctx) => await enqueueAutomaticCheck(ctx),
});
