import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

const BATCH = 200;

// Ends live sessions (terminals, logs, Docker streams) whose authorization
// no longer holds: a membership removed, changed or deactivated, or an
// organization deleted. Pending ones close now; open ones are flagged for
// the agent, which watches killRequested and closes the stream. Newest
// first: expired pending ones (closed by a cron every 15 minutes) can't
// connect anyway.
export const revokeLiveSessions = async (
	ctx: MutationCtx,
	scope:
		| { userId: string; organizationId?: string }
		| { organizationId: string },
) => {
	for (const status of ["pending", "open"] as const) {
		const sessions =
			"userId" in scope
				? (
						await ctx.db
							.query("liveSessions")
							.withIndex("by_userId_and_status", (q) =>
								q.eq("userId", scope.userId).eq("status", status),
							)
							.order("desc")
							.take(BATCH)
					).filter(
						(s) =>
							scope.organizationId === undefined ||
							s.organizationId === scope.organizationId,
					)
				: await ctx.db
						.query("liveSessions")
						.withIndex("by_organizationId_and_status", (q) =>
							q.eq("organizationId", scope.organizationId).eq("status", status),
						)
						.order("desc")
						.take(BATCH);
		for (const session of sessions) {
			if (status === "pending") {
				await ctx.db.patch("liveSessions", session._id, {
					status: "closed",
					closedAt: Date.now(),
					closeReason: "access revoked",
				});
			} else if (!session.killRequested) {
				await ctx.db.patch("liveSessions", session._id, {
					killRequested: true,
				});
			}
		}
	}
};

const end = async (ctx: MutationCtx, session: Doc<"liveSessions">) => {
	if (session.status === "pending") {
		await ctx.db.patch("liveSessions", session._id, {
			status: "closed",
			closedAt: Date.now(),
			closeReason: "signed out",
		});
	} else if (session.status === "open" && !session.killRequested) {
		await ctx.db.patch("liveSessions", session._id, { killRequested: true });
	}
};

// Terminals and file browsers end with the sign-in that opened them: one
// sign-in (sign-out, revoking it) or all of a user's but one (signing out
// other devices).
export const endInteractiveSessions = async (
	ctx: MutationCtx,
	scope:
		| { userId: string; authSessionId: string }
		| { userId: string; exceptAuthSessionId?: string },
) => {
	const logins =
		"authSessionId" in scope
			? (
					await ctx.db
						.query("liveSessionLogins")
						.withIndex("by_authSessionId", (q) =>
							q.eq("authSessionId", scope.authSessionId),
						)
						.take(BATCH)
				).filter((login) => login.userId === scope.userId)
			: (
					await ctx.db
						.query("liveSessionLogins")
						.withIndex("by_userId", (q) => q.eq("userId", scope.userId))
						.order("desc")
						.take(BATCH)
				).filter((login) => login.authSessionId !== scope.exceptAuthSessionId);
	for (const login of logins) {
		const session = await ctx.db.get("liveSessions", login.liveSessionId);
		if (session) await end(ctx, session);
	}
};
