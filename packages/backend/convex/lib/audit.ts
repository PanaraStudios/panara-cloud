import { components } from "../_generated/api";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { AuditDetails, AuditOutcome } from "../tables/security";
import { callingAgentId, optionalCaller } from "./access";
import type { AuditAction } from "./auditActions";
import { diffEnvNames } from "./serviceEvents";

export type AuditActor =
	| { type: "user"; userId: string; name?: string; email?: string }
	| {
			type: "apiKey";
			userId: string;
			apiKeyId: string;
			name?: string;
			email?: string;
	  }
	| { type: "agent"; agentId: string; name?: string }
	| { type: "system" }
	| { type: "anonymous"; email?: string };

export type AuditTarget = { type: string; id?: string; name?: string };

export type AuditEvent = {
	action: AuditAction;
	organizationId?: string;
	accountUserId?: string;
	target?: AuditTarget;
	outcome?: AuditOutcome;
	details?: AuditDetails;
	ip?: string;
	userAgent?: string;
	actor?: AuditActor;
};

const MAX_TEXT = 200;
const MAX_DETAIL = 500;
const MAX_DETAILS = 20;
// A last line of defence: callers pass names and flags, never credentials.
const SECRET_KEY =
	/pass(word|phrase)?|secret|token|private|cipher|credential|^key$|apikey/i;

const clip = (value: string | undefined, max = MAX_TEXT) =>
	value === undefined ? undefined : value.slice(0, max);

export const cleanDetails = (
	details: AuditDetails | undefined,
): AuditDetails | undefined => {
	if (!details) return undefined;
	const entries = Object.entries(details)
		.filter(([key]) => !SECRET_KEY.test(key))
		.slice(0, MAX_DETAILS)
		.map(([key, value]) => [
			key,
			typeof value === "string" ? value.slice(0, MAX_DETAIL) : value,
		]);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

export const userActor = async (
	ctx: QueryCtx,
	userId: string,
): Promise<AuditActor> => {
	const account = await ctx.runQuery(components.betterAuth.users.accountState, {
		userId,
	});
	return { type: "user", userId, name: account?.name, email: account?.email };
};

// Whoever runs the current function, with their name as it is now.
export const currentActor = async (ctx: QueryCtx): Promise<AuditActor> => {
	const caller = await optionalCaller(ctx);
	if (!caller) {
		const agentId = await callingAgentId(ctx);
		if (!agentId) return { type: "system" };
		const id = ctx.db.normalizeId("agents", agentId);
		const agent = id ? await ctx.db.get("agents", id) : null;
		return { type: "agent", agentId, name: agent?.name };
	}
	const account = await ctx.runQuery(components.betterAuth.users.accountState, {
		userId: caller.userId,
	});
	if (caller.apiKey) {
		const id = ctx.db.normalizeId("apiKeys", caller.apiKey.apiKeyId);
		const key = id ? await ctx.db.get("apiKeys", id) : null;
		return {
			type: "apiKey",
			userId: caller.userId,
			apiKeyId: caller.apiKey.apiKeyId,
			name: key?.name,
			email: account?.email,
		};
	}
	return {
		type: "user",
		userId: caller.userId,
		name: account?.name,
		email: account?.email,
	};
};

const actorFields = (actor: AuditActor) => {
	switch (actor.type) {
		case "user":
			return {
				actorUserId: actor.userId,
				actorName: clip(actor.name),
				actorEmail: clip(actor.email),
			};
		case "apiKey":
			return {
				actorUserId: actor.userId,
				actorName: clip(actor.name),
				actorEmail: clip(actor.email),
			};
		case "agent":
			return { actorName: clip(actor.name ?? actor.agentId) };
		case "anonymous":
			return { actorEmail: clip(actor.email) };
		case "system":
			return {};
	}
};

// One insert, in the same transaction as the change it describes.
export const recordAudit = async (ctx: MutationCtx, event: AuditEvent) => {
	const actor = event.actor ?? (await currentActor(ctx));
	await ctx.db.insert("auditEvents", {
		at: Date.now(),
		organizationId: event.organizationId,
		accountUserId: event.accountUserId,
		actorType: actor.type,
		...actorFields(actor),
		action: event.action,
		targetType: clip(event.target?.type),
		targetId: clip(event.target?.id),
		targetName: clip(event.target?.name),
		outcome: event.outcome ?? "success",
		ip: clip(event.ip, 64),
		userAgent: clip(event.userAgent, 300),
		details: cleanDetails(event.details),
	});
};

export const organizationName = async (
	ctx: QueryCtx,
	organizationId: string,
): Promise<string | undefined> => {
	const [organization] = await ctx.runQuery(
		components.betterAuth.account.organizations,
		{ organizationIds: [organizationId] },
	);
	return organization?.name;
};

// Which variables a save added, removed or changed, by name only.
export const envChangeDetails = (
	before: string,
	after: string,
): AuditDetails => {
	const { added, removed, changed } = diffEnvNames(before, after);
	const list = (names: string[]) => names.join(", ").slice(0, MAX_DETAIL);
	return {
		added: list(added),
		removed: list(removed),
		changed: list(changed),
	};
};
