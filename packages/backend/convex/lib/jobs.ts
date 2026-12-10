import { ConvexError, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getRootOrganizationId } from "../infra/access";
import type { jobSpec } from "../schema";
import type { ServiceTarget } from "../tables/serviceEvents";
import { serviceJobTrusted, trustedSinceQueued } from "./hostPolicy";

export type JobSpec = Infer<typeof jobSpec>;

export const LEASE_MS = 60_000;

// Deploys and builds an organization may have waiting at once: the agent's
// queue is shared by every organization (the root organization is exempt).
export const MAX_QUEUED_BUILDS_PER_ORG = 50;

// Jobs that create or scale a service with the user's bind mounts. Their
// `trusted` flag is always recomputed here, never taken from the caller.
const BIND_MOUNT_KINDS: ReadonlySet<string> = new Set([
	"application.deploy",
	"application.redeploy",
	"application.reload",
	"application.start",
	"application.previewDeploy",
	"application.rollback",
	"databases.deploy",
	"databases.start",
	"databases.reload",
	"databases.rebuild",
]);

// A pull request preview builds and runs a contributor's branch: never
// trusted, so the agent refuses its host binds, reserved volumes and
// host-reaching swarm settings whatever organization it is in.
const NEVER_TRUSTED_KINDS: ReadonlySet<string> = new Set([
	"application.previewDeploy",
]);

const serviceOf = (spec: JobSpec): ServiceTarget | null => {
	if ("applicationId" in spec) {
		return { kind: "application", id: spec.applicationId };
	}
	if ("databaseId" in spec) return { kind: "database", id: spec.databaseId };
	return null;
};

const withTrust = async (
	ctx: MutationCtx,
	job: { organizationId: string; spec: JobSpec; requestedBy?: string },
): Promise<JobSpec> => {
	if (!BIND_MOUNT_KINDS.has(job.spec.kind)) return job.spec;
	const { trusted: _ignored, ...spec } = job.spec as JobSpec & {
		trusted?: boolean;
	};
	if (NEVER_TRUSTED_KINDS.has(job.spec.kind)) return spec as JobSpec;
	const service = serviceOf(job.spec);
	return service &&
		(await serviceJobTrusted(ctx, job.organizationId, service, job.requestedBy))
		? ({ ...spec, trusted: true } as JobSpec)
		: (spec as JobSpec);
};

// The spec the agent is handed. The stored `trusted` says what held when
// the job was queued, and the agent reads the service as it is saved now,
// so trust is decided again here and dropped if it no longer holds.
export const specAtClaim = async (
	ctx: QueryCtx,
	job: Doc<"jobs">,
): Promise<JobSpec> => {
	const { trusted, ...spec } = job.spec as JobSpec & { trusted?: boolean };
	const service = serviceOf(job.spec);
	if (trusted !== true || !service || !BIND_MOUNT_KINDS.has(job.spec.kind)) {
		return job.spec;
	}
	return (await serviceJobTrusted(
		ctx,
		job.organizationId,
		service,
		job.requestedBy,
	)) && (await trustedSinceQueued(ctx, job, service))
		? job.spec
		: (spec as JobSpec);
};

// The agent reads a service's settings after it has claimed the job, in a
// read of its own. The query that returns them answers with this, so trust
// is decided for exactly the settings it hands over.
export const trustedAtRead = async (
	ctx: QueryCtx,
	job: Doc<"jobs">,
): Promise<boolean> =>
	((await specAtClaim(ctx, job)) as { trusted?: boolean }).trusted === true;

export const enqueueJob = async (
	ctx: MutationCtx,
	job: {
		organizationId: string;
		partition: string;
		group: string;
		spec: JobSpec;
		idempotent: boolean;
		usesBuildSlot?: boolean;
		maxAttempts?: number;
		requestedBy?: string;
		idempotencyKey?: string;
	},
): Promise<Id<"jobs">> => {
	if (job.idempotencyKey) {
		const existing = await ctx.db
			.query("jobs")
			.withIndex("by_idempotencyKey", (q) =>
				q.eq("idempotencyKey", job.idempotencyKey),
			)
			.first();
		if (existing) return existing._id;
	}
	if (job.usesBuildSlot) {
		const queued = await ctx.db
			.query("jobs")
			.withIndex("by_organizationId_and_status", (q) =>
				q.eq("organizationId", job.organizationId).eq("status", "queued"),
			)
			.filter((q) => q.eq(q.field("usesBuildSlot"), true))
			.take(MAX_QUEUED_BUILDS_PER_ORG);
		if (
			queued.length >= MAX_QUEUED_BUILDS_PER_ORG &&
			(await getRootOrganizationId(ctx)) !== job.organizationId
		) {
			throw new ConvexError(
				`This organization already has ${MAX_QUEUED_BUILDS_PER_ORG} deployments waiting; wait for them or cancel some`,
			);
		}
	}
	return await ctx.db.insert("jobs", {
		organizationId: job.organizationId,
		partition: job.partition,
		group: job.group,
		spec: await withTrust(ctx, job),
		status: "queued",
		attempts: 0,
		maxAttempts: job.maxAttempts ?? 1,
		idempotent: job.idempotent,
		usesBuildSlot: job.usesBuildSlot ?? false,
		cancelRequested: false,
		requestedBy: job.requestedBy,
		idempotencyKey: job.idempotencyKey,
	});
};

const RUNNING_SCAN = 20;

// For a service that is being deleted: its running build would otherwise
// keep going to the end, holding the server's build slot while the removal
// waits behind it in the same group.
export const requestCancelRunning = async (
	ctx: MutationCtx,
	group: string,
	kinds: readonly JobSpec["kind"][],
) => {
	const running = await ctx.db
		.query("jobs")
		.withIndex("by_group_and_status", (q) =>
			q.eq("group", group).eq("status", "running"),
		)
		.take(RUNNING_SCAN);
	for (const job of running) {
		if (job.cancelRequested || !kinds.includes(job.spec.kind)) continue;
		await ctx.db.patch("jobs", job._id, { cancelRequested: true });
	}
};
