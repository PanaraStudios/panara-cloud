import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
	type LogDriverSetting,
	logDriverError,
	shmSizeError,
} from "./dockerSwarm";

export type ServiceKind = "application" | "database";

export type RuntimeRef = {
	organizationId: string;
	serviceKind: ServiceKind;
	serviceId: string;
};

export type RuntimeValue = {
	shmSize?: string;
	logDriverSwarm?: {
		Name: string;
		Options?: { key: string; value: string }[];
	};
};

// `null` clears. Omitted means "leave it" for a merge and "clear it" for a
// replace: the database form resends every setting, so a missing one was cleared.
export type RuntimeWrite = {
	shmSize?: string | null;
	logDriverSwarm?: LogDriverSetting | null;
};

const rowOf = (ctx: QueryCtx, serviceKind: ServiceKind, serviceId: string) =>
	ctx.db
		.query("serviceRuntimeSettings")
		.withIndex("by_service", (q) =>
			q.eq("serviceKind", serviceKind).eq("serviceId", serviceId),
		)
		.unique();

export const readRuntimeSettings = async (
	ctx: QueryCtx,
	serviceKind: ServiceKind,
	serviceId: string,
): Promise<RuntimeValue> => {
	const row = await rowOf(ctx, serviceKind, serviceId);
	if (!row) return {};
	return {
		...(row.shmSize !== undefined ? { shmSize: row.shmSize } : {}),
		...(row.logDriverSwarm !== undefined
			? { logDriverSwarm: row.logDriverSwarm }
			: {}),
	};
};

const cleanDriver = (
	driver: LogDriverSetting | null | undefined,
): RuntimeValue["logDriverSwarm"] | null => {
	if (!driver) return null;
	const problem = logDriverError(driver);
	if (problem) throw new ConvexError(problem);
	const name = driver.Name?.trim() ?? "";
	if (!name) return null;
	const options = (driver.Options ?? [])
		.map((option) => ({ key: option.key.trim(), value: option.value.trim() }))
		.filter((option) => option.key && option.value);
	return {
		Name: name,
		...(options.length > 0 ? { Options: options } : {}),
	};
};

const cleanShm = (value: string | null | undefined): string | null => {
	if (!value) return null;
	const problem = shmSizeError(value);
	if (problem) throw new ConvexError(problem);
	return value.trim();
};

// One row per service, created on the first value and deleted when both
// fields are cleared.
export const writeRuntimeSettings = async (
	ctx: MutationCtx,
	ref: RuntimeRef,
	update: RuntimeWrite,
	mode: "merge" | "replace",
) => {
	const existing = await rowOf(ctx, ref.serviceKind, ref.serviceId);
	const next: RuntimeValue = {};

	const shmProvided = mode === "replace" || update.shmSize !== undefined;
	if (!shmProvided) {
		if (existing?.shmSize !== undefined) next.shmSize = existing.shmSize;
	} else {
		const shm = cleanShm(update.shmSize);
		if (shm) next.shmSize = shm;
	}

	const driverProvided =
		mode === "replace" || update.logDriverSwarm !== undefined;
	if (!driverProvided) {
		if (existing?.logDriverSwarm) next.logDriverSwarm = existing.logDriverSwarm;
	} else {
		const driver = cleanDriver(update.logDriverSwarm);
		if (driver) next.logDriverSwarm = driver;
	}

	if (!next.shmSize && !next.logDriverSwarm) {
		if (existing) await ctx.db.delete("serviceRuntimeSettings", existing._id);
		return;
	}
	if (existing) {
		await ctx.db.patch("serviceRuntimeSettings", existing._id, {
			shmSize: next.shmSize,
			logDriverSwarm: next.logDriverSwarm,
		});
		return;
	}
	await ctx.db.insert("serviceRuntimeSettings", {
		organizationId: ref.organizationId,
		serviceKind: ref.serviceKind,
		serviceId: ref.serviceId,
		...next,
	});
};

export const deleteRuntimeSettings = async (
	ctx: MutationCtx,
	serviceKind: ServiceKind,
	serviceId: string,
) => {
	const existing = await rowOf(ctx, serviceKind, serviceId);
	if (existing) await ctx.db.delete("serviceRuntimeSettings", existing._id);
};
