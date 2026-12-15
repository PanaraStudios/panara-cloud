import bcrypt from "bcryptjs";
import { type Infer, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { encryptSecret } from "../lib/crypto";
import { enqueueJob } from "../lib/jobs";
import { deleteSecret, putSecret, readSecret } from "../lib/secrets";
import { LOCAL_PARTITION } from "../tables/core";
import { traefikGroup } from "./hostJobs";

// The Traefik dashboard and API are served behind basic auth. The password
// is generated here and kept encrypted so the panel can show it again; the
// agent is handed only its bcrypt hash. Both are rows in `secrets`, owned by
// the host's traefikSettings row.
export const DASHBOARD_USER = "admin";
export const DASHBOARD_PORT = 8080;
// The dynamic file the agent writes the dashboard's router and password
// hash to (apps/agent/src/infra/traefik/config.ts); the file browser
// neither shows nor writes it.
export const DASHBOARD_CONFIG_FILE = "__dashboard.yml";
// The other dynamic files the agent writes and the file browser neither
// shows nor writes: the panel router's via middleware, which holds the via
// secret, and the middleware every entry point names.
export const MANAGED_TRAEFIK_FILES = [
	"__panel-via.yml",
	"__internal-headers.yml",
];
const PASSWORD_SECRET = "infra.traefikDashboardPassword";
const HASH_SECRET = "infra.traefikDashboardHash";

// What an agent announces when it serves the dashboard behind the password.
// An agent without it would switch on Traefik's unauthenticated API, so it
// is told the dashboard is off.
export const DASHBOARD_AUTH_CAPABILITY = "traefik.dashboardAuth";

const ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const PASSWORD_LENGTH = 32;
// Traefik checks the hash on every request to the dashboard.
const BCRYPT_COST = 10;

// 64 characters, so a byte's low six bits pick one without bias.
const generatePassword = (): string =>
	Array.from(
		crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH)),
		(byte) => ALPHABET[byte & 63],
	).join("");

const sealed = v.object({ iv: v.string(), ciphertext: v.string() });
export const sealedDashboardCredentials = v.object({
	password: sealed,
	hash: sealed,
});
export type SealedDashboardCredentials = Infer<
	typeof sealedDashboardCredentials
>;

// Call from actions only: the password needs real randomness (mutations use
// a seeded PRNG), and so does encryptSecret.
export const sealDashboardCredentials =
	async (): Promise<SealedDashboardCredentials> => {
		const password = generatePassword();
		const hash = bcrypt.hashSync(password, BCRYPT_COST);
		return {
			password: await encryptSecret(password),
			hash: await encryptSecret(hash),
		};
	};

export const putDashboardCredentials = async (
	ctx: MutationCtx,
	settings: { _id: Id<"traefikSettings">; organizationId: string },
	credentials: SealedDashboardCredentials,
) => {
	const owner = {
		organizationId: settings.organizationId,
		ownerId: settings._id,
	};
	await putSecret(ctx, {
		...owner,
		kind: PASSWORD_SECRET,
		...credentials.password,
	});
	await putSecret(ctx, { ...owner, kind: HASH_SECRET, ...credentials.hash });
};

export const deleteDashboardCredentials = async (
	ctx: MutationCtx,
	settingsId: Id<"traefikSettings">,
) => {
	await deleteSecret(ctx, PASSWORD_SECRET, settingsId);
	await deleteSecret(ctx, HASH_SECRET, settingsId);
};

export const hasDashboardCredentials = async (
	ctx: QueryCtx,
	settingsId: Id<"traefikSettings">,
): Promise<boolean> =>
	(await ctx.db
		.query("secrets")
		.withIndex("by_kind_and_ownerId", (q) =>
			q.eq("kind", HASH_SECRET).eq("ownerId", settingsId),
		)
		.unique()) !== null;

export const readDashboardPassword = (
	ctx: QueryCtx,
	settingsId: Id<"traefikSettings">,
) => readSecret(ctx, PASSWORD_SECRET, settingsId);

// The htpasswd line Traefik's basicAuth middleware takes.
export const readDashboardUser = async (
	ctx: QueryCtx,
	settingsId: Id<"traefikSettings">,
): Promise<string | null> => {
	const hash = await readSecret(ctx, HASH_SECRET, settingsId);
	return hash ? `${DASHBOARD_USER}:${hash}` : null;
};

const MAX_HOSTS = 1000;

// A dashboard switched on before it had a password is served without one.
// Called when an agent that can protect it comes online (after an upgrade):
// each such host gets a password and its Traefik is configured again.
export const protectOpenDashboards = async (ctx: MutationCtx) => {
	const hosts = await ctx.db.query("traefikSettings").take(MAX_HOSTS);
	for (const settings of hosts) {
		if (!settings.dashboardEnabled) continue;
		if (await hasDashboardCredentials(ctx, settings._id)) continue;
		await ctx.scheduler.runAfter(0, internal.infra.webServer.protectDashboard, {
			settingsId: settings._id,
		});
	}
};

const WAITING_SCAN = 20;

// A host that could not be reached when its dashboard got its password, or
// was switched off, still runs Traefik's unauthenticated API: the apply
// that would have closed it failed, and nothing asks for another. A host
// whose dashboard was off all along still has the `api` block older
// releases wrote, and with it api@internal, until something applies its
// Traefik. The agent says so in the Traefik state it reports the next
// time a job reads that host (`insecureApi`,
// apps/agent/src/handlers/infra/host.ts), and the apply is queued here.
// An apply never leaves such an API, so a host that is closed stops being
// reported.
export const closeInsecureApi = async (
	ctx: MutationCtx,
	host: { organizationId: string; partition: string },
	traefikState: string,
) => {
	let state: { insecureApi?: unknown } | null;
	try {
		state = JSON.parse(traefikState);
	} catch {
		return;
	}
	if (state?.insecureApi !== true) return;
	const group = traefikGroup(host.partition);
	for (const status of ["queued", "running"] as const) {
		const waiting = await ctx.db
			.query("jobs")
			.withIndex("by_group_and_status", (q) =>
				q.eq("group", group).eq("status", status),
			)
			.take(WAITING_SCAN);
		if (waiting.some((job) => job.spec.kind === "infra.traefikApply")) return;
	}
	await enqueueJob(ctx, {
		organizationId: host.organizationId,
		partition: host.partition,
		group,
		spec: {
			kind: "infra.traefikApply",
			serverId:
				host.partition === LOCAL_PARTITION
					? undefined
					: (host.partition as Id<"servers">),
		},
		idempotent: true,
		maxAttempts: 3,
	});
};
