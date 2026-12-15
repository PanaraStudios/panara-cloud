import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import {
	internalMutation,
	internalQuery,
	type MutationCtx,
	mutation,
	type QueryCtx,
	query,
} from "../_generated/server";
import { recordAudit } from "../lib/audit";
import { requireLease } from "../lib/lease";
import {
	type Access,
	canAccessEnvironment,
	canAccessProject,
	requirePermission,
} from "../lib/permissions";
import { requireRecentStepUp } from "../lib/stepUp";
import { vaultProviderType } from "../tables/platform";
import { assertProviderName, maskConfig } from "./lib/providerConfig";
import { deleteSecret, readSecretFields, writeSecret } from "./lib/secrets";
import { VAULT_SPECS } from "./lib/vaultClients";

export const VAULT_SECRET_KIND = "platform.vaultProvider";
const MAX_PROVIDERS = 200;

export const vaultAssignments = v.array(
	v.object({
		projectId: v.id("projects"),
		environmentIds: v.array(v.id("environments")),
	}),
);

const vaultAction = v.union(
	v.literal("read"),
	v.literal("create"),
	v.literal("update"),
	v.literal("delete"),
);
const encrypted = v.object({ iv: v.string(), ciphertext: v.string() });

const toPublic = (provider: Doc<"vaultProviders">) => ({
	...provider,
	config: maskConfig(VAULT_SPECS[provider.providerType], provider.config),
});

// Every member holds vaultProvider.read, so a scoped one is told only of the
// assignments to projects and environments given to them. An assignment
// whose listed environments are all outside their scope is left out: with
// an empty list it would read as every environment of the project.
const visibleTo = (access: Access, provider: Doc<"vaultProviders">) => {
	if (!access.scope) return toPublic(provider);
	const assignments = provider.assignments.flatMap((assignment) => {
		if (!canAccessProject(access, assignment.projectId)) return [];
		if (assignment.environmentIds.length === 0) return [assignment];
		const environmentIds = assignment.environmentIds.filter((id) =>
			canAccessEnvironment(access, id),
		);
		return environmentIds.length > 0 ? [{ ...assignment, environmentIds }] : [];
	});
	return toPublic({ ...provider, assignments });
};

const findByName = (ctx: QueryCtx, organizationId: string, name: string) =>
	ctx.db
		.query("vaultProviders")
		.withIndex("by_organizationId_and_name", (q) =>
			q.eq("organizationId", organizationId).eq("name", name),
		)
		.unique();

const assertNameAvailable = async (
	ctx: QueryCtx,
	organizationId: string,
	name: string,
	exceptId?: Id<"vaultProviders">,
) => {
	assertProviderName(name);
	const existing = await findByName(ctx, organizationId, name);
	if (existing && existing._id !== exceptId) {
		throw new ConvexError(
			`A vault provider named "${name}" already exists in this organization`,
		);
	}
};

type VaultAssignment = (typeof vaultAssignments.type)[number];

// A project or environment that has been deleted is dropped. One that still
// exists in another organization (or on another project) is rejected. An
// empty environmentIds list means every environment of the project, so when
// every listed environment is gone the whole assignment is dropped — leaving
// the empty list would widen it to environments the user never chose.
const sanitizeAssignments = async (
	ctx: QueryCtx,
	organizationId: string,
	assignments: readonly VaultAssignment[],
): Promise<VaultAssignment[]> => {
	const kept: VaultAssignment[] = [];
	for (const assignment of assignments) {
		const project = await ctx.db.get("projects", assignment.projectId);
		if (!project) continue;
		if (project.organizationId !== organizationId) {
			throw new ConvexError(
				"Assignment references a project outside this organization",
			);
		}
		if (assignment.environmentIds.length === 0) {
			kept.push(assignment);
			continue;
		}
		const environmentIds: VaultAssignment["environmentIds"] = [];
		for (const environmentId of assignment.environmentIds) {
			const environment = await ctx.db.get("environments", environmentId);
			if (!environment) continue;
			if (environment.projectId !== project._id) {
				throw new ConvexError(
					"Assignment references an environment outside the selected project",
				);
			}
			environmentIds.push(environmentId);
		}
		if (environmentIds.length === 0) continue;
		kept.push({ projectId: assignment.projectId, environmentIds });
	}
	return kept;
};

const providersFor = (ctx: QueryCtx, organizationId: string) =>
	ctx.db
		.query("vaultProviders")
		.withIndex("by_organizationId_and_name", (q) =>
			q.eq("organizationId", organizationId),
		)
		.take(MAX_PROVIDERS);

export const forgetProject = async (
	ctx: MutationCtx,
	organizationId: string,
	projectId: Id<"projects">,
) => {
	for (const provider of await providersFor(ctx, organizationId)) {
		const assignments = provider.assignments.filter(
			(assignment) => assignment.projectId !== projectId,
		);
		if (assignments.length === provider.assignments.length) continue;
		await ctx.db.patch("vaultProviders", provider._id, { assignments });
	}
};

export const forgetEnvironment = async (
	ctx: MutationCtx,
	organizationId: string,
	environmentId: Id<"environments">,
) => {
	for (const provider of await providersFor(ctx, organizationId)) {
		let changed = false;
		const assignments: VaultAssignment[] = [];
		for (const assignment of provider.assignments) {
			if (!assignment.environmentIds.includes(environmentId)) {
				assignments.push(assignment);
				continue;
			}
			changed = true;
			const environmentIds = assignment.environmentIds.filter(
				(id) => id !== environmentId,
			);
			if (environmentIds.length === 0) continue;
			assignments.push({ ...assignment, environmentIds });
		}
		if (!changed) continue;
		await ctx.db.patch("vaultProviders", provider._id, { assignments });
	}
};

export const list = query({
	args: { organizationId: v.string() },
	handler: async (ctx, { organizationId }) => {
		const access = await requirePermission(
			ctx,
			organizationId,
			"vaultProvider",
			"read",
		);
		const providers = await ctx.db
			.query("vaultProviders")
			.withIndex("by_organizationId_and_name", (q) =>
				q.eq("organizationId", organizationId),
			)
			.take(MAX_PROVIDERS);
		return providers.map((provider) => visibleTo(access, provider));
	},
});

export const get = query({
	args: { vaultProviderId: v.id("vaultProviders") },
	handler: async (ctx, { vaultProviderId }) => {
		const provider = await ctx.db.get("vaultProviders", vaultProviderId);
		if (!provider) return null;
		const access = await requirePermission(
			ctx,
			provider.organizationId,
			"vaultProvider",
			"read",
		);
		return visibleTo(access, provider);
	},
});

const vaultTarget = (
	id: string,
	provider: { name: string; providerType: string },
) => ({ type: provider.providerType, id, name: provider.name });

export const remove = mutation({
	args: { vaultProviderId: v.id("vaultProviders") },
	handler: async (ctx, { vaultProviderId }) => {
		const provider = await ctx.db.get("vaultProviders", vaultProviderId);
		if (!provider) return;
		await requirePermission(
			ctx,
			provider.organizationId,
			"vaultProvider",
			"delete",
		);
		await requireRecentStepUp(ctx, provider.organizationId);
		await deleteSecret(ctx, VAULT_SECRET_KIND, vaultProviderId);
		await ctx.db.delete("vaultProviders", vaultProviderId);
		await recordAudit(ctx, {
			action: "vault_provider.delete",
			organizationId: provider.organizationId,
			target: vaultTarget(vaultProviderId, provider),
		});
	},
});

export const authorize = internalQuery({
	args: { organizationId: v.string(), action: vaultAction },
	handler: async (ctx, { organizationId, action }) => {
		await requirePermission(ctx, organizationId, "vaultProvider", action);
	},
});

export const insert = internalMutation({
	args: {
		organizationId: v.string(),
		name: v.string(),
		providerType: vaultProviderType,
		config: v.record(v.string(), v.string()),
		assignments: vaultAssignments,
		secret: encrypted,
	},
	handler: async (ctx, { secret, ...provider }) => {
		await requirePermission(
			ctx,
			provider.organizationId,
			"vaultProvider",
			"create",
		);
		await assertNameAvailable(ctx, provider.organizationId, provider.name);
		// Deleting a project or environment cleans up at most this many
		// providers' assignments.
		const existing = await providersFor(ctx, provider.organizationId);
		if (existing.length >= MAX_PROVIDERS) {
			throw new ConvexError(
				`An organization can have at most ${MAX_PROVIDERS} secret providers`,
			);
		}
		const assignments = await sanitizeAssignments(
			ctx,
			provider.organizationId,
			provider.assignments,
		);
		await requireRecentStepUp(ctx, provider.organizationId);
		const vaultProviderId = await ctx.db.insert("vaultProviders", {
			...provider,
			assignments,
		});
		await writeSecret(ctx, {
			organizationId: provider.organizationId,
			kind: VAULT_SECRET_KIND,
			ownerId: vaultProviderId,
			secret,
		});
		await recordAudit(ctx, {
			action: "vault_provider.create",
			organizationId: provider.organizationId,
			target: vaultTarget(vaultProviderId, provider),
		});
		return vaultProviderId;
	},
});

export const patch = internalMutation({
	args: {
		vaultProviderId: v.id("vaultProviders"),
		name: v.string(),
		providerType: vaultProviderType,
		config: v.record(v.string(), v.string()),
		assignments: vaultAssignments,
		secret: encrypted,
	},
	handler: async (ctx, { vaultProviderId, secret, ...fields }) => {
		const provider = await ctx.db.get("vaultProviders", vaultProviderId);
		if (!provider) throw new ConvexError("Vault provider not found");
		await requirePermission(
			ctx,
			provider.organizationId,
			"vaultProvider",
			"update",
		);
		await assertNameAvailable(
			ctx,
			provider.organizationId,
			fields.name,
			vaultProviderId,
		);
		const assignments = await sanitizeAssignments(
			ctx,
			provider.organizationId,
			fields.assignments,
		);
		await requireRecentStepUp(ctx, provider.organizationId);
		await recordAudit(ctx, {
			action: "vault_provider.update",
			organizationId: provider.organizationId,
			target: vaultTarget(vaultProviderId, fields),
		});
		await ctx.db.replace("vaultProviders", vaultProviderId, {
			organizationId: provider.organizationId,
			...fields,
			assignments,
		});
		await writeSecret(ctx, {
			organizationId: provider.organizationId,
			kind: VAULT_SECRET_KIND,
			ownerId: vaultProviderId,
			secret,
		});
	},
});

const withCredentials = async (
	ctx: QueryCtx,
	provider: Doc<"vaultProviders">,
) => ({
	_id: provider._id,
	name: provider.name,
	providerType: provider.providerType,
	assignments: provider.assignments,
	public: Object.fromEntries(
		Object.entries(provider.config).map(([k, value]) => [k, String(value)]),
	),
	secret: (await readSecretFields(ctx, VAULT_SECRET_KIND, provider._id)) ?? {},
});

export type VaultProviderWithCredentials = Awaited<
	ReturnType<typeof withCredentials>
>;

// For actions acting on behalf of the signed-in user (update, test, list names).
// Every member holds vaultProvider.read, so a member gets a provider only for
// a project and environment given to them: `scope` is what they named.
export const getWithCredentials = internalQuery({
	args: {
		vaultProviderId: v.id("vaultProviders"),
		action: vaultAction,
		scope: v.optional(
			v.object({
				projectId: v.id("projects"),
				environmentId: v.optional(v.id("environments")),
			}),
		),
	},
	handler: async (ctx, { vaultProviderId, action, scope }) => {
		const provider = await ctx.db.get("vaultProviders", vaultProviderId);
		if (!provider) throw new ConvexError("Vault provider not found");
		const access = await requirePermission(
			ctx,
			provider.organizationId,
			"vaultProvider",
			action,
		);
		if (access.scope) {
			if (!scope || !canAccessProject(access, scope.projectId)) {
				throw new ConvexError("You don't have access to this project");
			}
			if (scope.environmentId) {
				if (!canAccessEnvironment(access, scope.environmentId)) {
					throw new ConvexError("You don't have access to this environment");
				}
			} else {
				// Without an environment the assignment check accepts any
				// of the project's, so one of them must be the member's.
				const enabled = provider.assignments.filter(
					(assignment) => assignment.projectId === scope.projectId,
				);
				const reachable = enabled.some(
					(assignment) =>
						assignment.environmentIds.length === 0 ||
						assignment.environmentIds.some((id) =>
							canAccessEnvironment(access, id),
						),
				);
				if (enabled.length > 0 && !reachable) {
					throw new ConvexError(
						"This vault provider is only enabled for environments you don't have access to",
					);
				}
			}
		}
		return {
			organizationId: provider.organizationId,
			...(await withCredentials(ctx, provider)),
		};
	},
});

const providersByName = async (
	ctx: QueryCtx,
	organizationId: string,
	names: string[],
) => {
	const result: VaultProviderWithCredentials[] = [];
	for (const name of new Set(names)) {
		const provider = await findByName(ctx, organizationId, name);
		if (provider) result.push(await withCredentials(ctx, provider));
	}
	return result;
};

export const loadForResolution = internalQuery({
	args: { organizationId: v.string(), names: v.array(v.string()) },
	handler: async (ctx, { organizationId, names }) =>
		providersByName(ctx, organizationId, names),
});

// The job's organization bounds which providers an agent can read; the
// project must belong to it so a lease can't be used against another org.
export const loadForJob = internalQuery({
	args: {
		jobId: v.id("jobs"),
		leaseId: v.string(),
		projectId: v.id("projects"),
		environmentId: v.optional(v.id("environments")),
		names: v.array(v.string()),
	},
	handler: async (ctx, args) => {
		const { job } = await requireLease(ctx, args.jobId, args.leaseId);
		const project = await ctx.db.get("projects", args.projectId);
		if (!project || project.organizationId !== job.organizationId) {
			throw new ConvexError("Project not found");
		}
		if (args.environmentId) {
			const environment = await ctx.db.get("environments", args.environmentId);
			if (!environment || environment.projectId !== project._id) {
				throw new ConvexError("Environment not found");
			}
		}
		return {
			organizationId: job.organizationId,
			providers: await providersByName(ctx, job.organizationId, args.names),
		};
	},
});
