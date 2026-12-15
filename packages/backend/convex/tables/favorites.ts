import { defineTable } from "convex/server";
import { v } from "convex/values";

// A table 0.1.12 does not have, so a rollback to it keeps working: the old
// schema accepts extra tables and rejects a new field on one it knows. Once a
// release with this table ships, what a later one needs goes into a new
// table, never a new field here.

export const favoriteKind = v.union(
	v.literal("project"),
	v.literal("service"),
	v.literal("server"),
);

export const favoritesTables = {
	// What a person pinned to the sidebar's Favorites, per organization. Rows
	// are read and written only by their own person (favorites.ts); a pin
	// whose target is gone or out of reach is simply not listed.
	favorites: defineTable({
		organizationId: v.string(),
		userId: v.string(),
		kind: favoriteKind,
		// A project, service or server id; "local" for the panel host.
		targetId: v.string(),
	}).index("by_organizationId_and_userId", ["organizationId", "userId"]),
};
