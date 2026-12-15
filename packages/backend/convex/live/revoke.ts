import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { closeLiveSession } from "./lib";
import { markKilled } from "./sandboxes";

const BATCH = 200;

// Ends live sessions (terminals, logs, Docker streams) whose authorization
// no longer holds: a membership removed, changed or deactivated, an
// organization deleted, or the API key that opened them deleted. Pending
// ones close now; open ones are flagged for the agent, which watches
// killRequested and closes the stream. Newest first: expired pending ones
// (closed by a cron every 15 minutes) can't connect anyway.
//
// Closing a sandbox session's stream stops its running command but not what
// that command left in the background, so when the access is gone for good
// (a key deleted, a member removed or deactivated, an organization deleted)
// the sandboxes those sessions ran in are killed too. A role or grant change
// only ends the streams: the sandbox may be someone else's.
export const revokeLiveSessions = async (
	ctx: MutationCtx,
	scope:
		| { userId: string; organizationId?: string }
		| { organizationId: string }
		| { apiKeyId: string },
	{ killSandboxes = !("userId" in scope) }: { killSandboxes?: boolean } = {},
) => {
	const keySessions =
		"apiKeyId" in scope
			? await Promise.all(
					(
						await ctx.db
							.query("liveSessionKeys")
							.withIndex("by_apiKeyId", (q) => q.eq("apiKeyId", scope.apiKeyId))
							.take(BATCH)
					).map((link) => ctx.db.get("liveSessions", link.liveSessionId)),
				)
			: [];
	for (const status of ["pending", "open"] as const) {
		const sessions =
			"apiKeyId" in scope
				? keySessions.filter(
						(s): s is Doc<"liveSessions"> => s?.status === status,
					)
				: "userId" in scope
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
								q
									.eq("organizationId", scope.organizationId)
									.eq("status", status),
							)
							.order("desc")
							.take(BATCH);
		for (const session of sessions) {
			if (status === "pending") {
				await closeLiveSession(ctx, session._id, {
					closedAt: Date.now(),
					closeReason: "access revoked",
				});
				continue;
			}
			if (!session.killRequested) {
				await ctx.db.patch("liveSessions", session._id, {
					killRequested: true,
				});
			}
			if (killSandboxes && session.request.kind === "sandbox") {
				const sandbox = await ctx.db.get(
					"sandboxes",
					session.request.sandboxId,
				);
				if (sandbox && sandbox.status !== "killed") {
					await markKilled(ctx, sandbox, { removeContainer: true });
				}
			}
		}
	}
};

const end = async (ctx: MutationCtx, session: Doc<"liveSessions">) => {
	if (session.status === "pending") {
		await closeLiveSession(ctx, session._id, {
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
