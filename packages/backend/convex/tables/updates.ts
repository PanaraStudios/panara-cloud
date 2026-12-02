import { defineTable } from "convex/server";
import { v } from "convex/values";

// Update checks are instance-wide and live in tables 0.1.10 does not have.
// A rollback applies the old schema, which accepts extra tables and rejects
// a new field on a table it already knows. Once a release with these tables
// ships they are such a table too: what a later release needs goes into a
// new table, never a new field here.
export const updatesTables = {
	// One row, key "instance". No row means automatic checks are on: a check
	// only looks, it never installs.
	panelUpdates: defineTable({
		key: v.literal("instance"),
		autoCheck: v.boolean(),
		// The version the agent reported at its last start (agent.hello).
		runningVersion: v.optional(v.string()),
		// The running version before the last change, and when the change was
		// seen. Only set when an earlier start reported a different version,
		// so a fresh install has neither and shows no "Updated to" notice.
		previousVersion: v.optional(v.string()),
		versionChangedAt: v.optional(v.number()),
		// The newest "Update panel" job, which the Updates screen shows
		// (infra/panel.lastUpdate). Update checks share its job group.
		lastUpdateJobId: v.optional(v.id("jobs")),
		// The newest update check, manual or automatic: whether one is
		// queued or running, and when it was asked for.
		lastCheckJobId: v.optional(v.id("jobs")),
		// The outcome of the last check that finished.
		currentVersion: v.optional(v.string()),
		releaseTag: v.optional(v.string()),
		latestVersion: v.optional(v.string()),
		updateAvailable: v.optional(v.boolean()),
		checkedAt: v.optional(v.number()),
		error: v.optional(v.string()),
		releaseNotes: v.optional(v.string()),
	}).index("by_key", ["key"]),

	// The version each user has dismissed the "Updated to" notice for.
	updateNotices: defineTable({
		userId: v.string(),
		seenVersion: v.string(),
		dismissedAt: v.optional(v.number()),
	}).index("by_userId", ["userId"]),
};
