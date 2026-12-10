import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { parseYaml } from "./boundedYaml";
import {
	NETWORK_NAME,
	type SharedName,
	sharedNetworkNames,
} from "./composePolicy";

const MAX_NAMES = 2000;
const MAX_STACKS = 2000;
const MAX_DOMAINS = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

type Stack = Pick<
	Doc<"compose">,
	"randomize" | "suffix" | "isolatedDeployment"
>;

// A randomized stack deploys `web` as `web-<suffix>`; domains and service
// networks may name either.
const withoutSuffix = (stack: Stack, name: string) =>
	stack.randomize &&
	!stack.isolatedDeployment &&
	stack.suffix &&
	name.endsWith(`-${stack.suffix.toLowerCase()}`)
		? name.slice(0, -stack.suffix.length - 1)
		: name;

const routedServices = async (ctx: QueryCtx, compose: Doc<"compose">) =>
	compose.isolatedDeployment
		? []
		: (
				await ctx.db
					.query("domains")
					.withIndex("by_owner", (q) =>
						q.eq("owner.kind", "compose").eq("owner.id", compose._id),
					)
					.take(MAX_DOMAINS)
			).flatMap((domain) =>
				domain.serviceName ? [domain.serviceName.toLowerCase()] : [],
			);

const grantedNames = async (ctx: QueryCtx, compose: Doc<"compose">) => {
	const grant = await ctx.db
		.query("composeSharedNameGrants")
		.withIndex("by_composeId", (q) => q.eq("composeId", compose._id))
		.first();
	return new Set(
		grant && grant.serverId === compose.serverId ? grant.names : [],
	);
};

// Which of `names` (compared without regard to case, as Docker's DNS does)
// already belong to someone else on the server `compose` deploys to:
// - the app name of another application, preview, database or compose
//   service there: a Swarm service answers to it;
// - a container name of another compose service there
//   (`<appName>-<service>`, with or without the replica's number, or
//   `<appName>_<service>` for a stack);
// - the name of a service of another compose stack there. Docker may answer
//   a container on several networks from panara-cloud-network even when its
//   own stack's network knows the name too (seen on Docker 27.5.1: `db` on
//   the shared network answered every lookup of `db`), so nothing on the
//   shared network may share a service name with another stack there.
//   Isolated stacks (the default since 0.2.2) keep their services off the
//   shared network; a name the stack already answered to there when 0.2.2
//   was installed stays its own (composeSharedNameGrants).
export const takenSharedNames = async (
	ctx: QueryCtx,
	compose: Doc<"compose">,
	names: string[],
): Promise<string[]> => {
	const wanted = new Map<string, string>();
	for (const name of names) {
		const given = name.trim();
		if (given && !wanted.has(given.toLowerCase())) {
			wanted.set(given.toLowerCase(), given);
		}
	}
	if (wanted.size > MAX_NAMES) {
		throw new ConvexError("The compose file has too many names to check");
	}
	const taken = new Set<string>();

	for (const [lower, given] of wanted) {
		for (const appName of new Set([lower, given])) {
			const [application, preview, database, stack] = await Promise.all([
				ctx.db
					.query("applications")
					.withIndex("by_appName", (q) => q.eq("appName", appName))
					.first(),
				ctx.db
					.query("applicationPreviews")
					.withIndex("by_appName", (q) => q.eq("appName", appName))
					.first(),
				ctx.db
					.query("databases")
					.withIndex("by_appName", (q) => q.eq("appName", appName))
					.first(),
				ctx.db
					.query("compose")
					.withIndex("by_appName", (q) => q.eq("appName", appName))
					.first(),
			]);
			const previewed = preview
				? await ctx.db.get("applications", preview.applicationId)
				: null;
			if (
				[application, previewed, database, stack].some(
					(owner) =>
						owner !== null &&
						owner._id !== compose._id &&
						owner.serverId === compose.serverId,
				)
			) {
				taken.add(lower);
			}
		}
	}

	const granted = await grantedNames(ctx, compose);
	const stacks = await ctx.db
		.query("compose")
		.withIndex("by_serverId", (q) => q.eq("serverId", compose.serverId))
		.take(MAX_STACKS);
	for (const other of stacks) {
		if (other._id === compose._id) continue;
		const keys = new Set(
			(other.services ?? []).map((key) => key.toLowerCase()),
		);
		if (keys.size === 0) continue;
		const app = other.appName.toLowerCase();
		for (const lower of wanted.keys()) {
			if (keys.has(lower) && !granted.has(lower)) taken.add(lower);
			if (!lower.startsWith(`${app}-`) && !lower.startsWith(`${app}_`)) {
				continue;
			}
			const rest = lower.slice(app.length + 1);
			if (keys.has(rest) || keys.has(rest.replace(/[-_]\d+$/, ""))) {
				taken.add(lower);
			}
		}
	}
	return [...taken].map((lower) => wanted.get(lower) ?? lower);
};

const joinShared = (networks: unknown): unknown =>
	Array.isArray(networks)
		? [...networks, NETWORK_NAME]
		: isRecord(networks)
			? { [NETWORK_NAME]: {}, ...networks }
			: [NETWORK_NAME];

// The names a stored compose file would answer to on a shared network once
// deployed: what the file says, with the services a domain routes to joined
// to panara-cloud-network and the suffix of randomized names, as the agent
// renders them. Variables are still unresolved here; the agent reads the
// resolved file again before it runs anything.
export const storedSharedNames = async (
	ctx: QueryCtx,
	compose: Doc<"compose">,
	content: string,
): Promise<SharedName[]> => {
	let spec: unknown;
	try {
		spec = parseYaml(content, { merge: true });
	} catch {
		return [];
	}
	if (!isRecord(spec) || !isRecord(spec.services)) return [];
	const routed = new Set(
		(await routedServices(ctx, compose)).map((name) =>
			withoutSuffix(compose, name),
		),
	);
	const services = Object.fromEntries(
		Object.entries(spec.services).map(([key, service]) => [
			key,
			isRecord(service) && routed.has(key.toLowerCase())
				? { ...service, networks: joinShared(service.networks) }
				: service,
		]),
	);
	const randomized =
		compose.randomize && !compose.isolatedDeployment && compose.suffix;
	return sharedNetworkNames({ ...spec, services }, compose.appName).map(
		(entry) =>
			randomized && (entry.kind === "key" || entry.kind === "container_name")
				? { ...entry, name: `${entry.name}-${compose.suffix}` }
				: entry,
	);
};

// The names `compose` answers to on a shared network as it stands: those of
// its saved and last deployed raw files, or, for a file from git (which
// the backend never reads), the services its domains route to.
export const currentSharedNames = async (
	ctx: QueryCtx,
	compose: Doc<"compose">,
): Promise<string[]> => {
	const names = new Set<string>();
	if (compose.sourceType === "raw") {
		for (const table of ["composeFiles", "composeDeployedFiles"] as const) {
			const row = await ctx.db
				.query(table)
				.withIndex("by_composeId", (q) => q.eq("composeId", compose._id))
				.first();
			for (const { name } of await storedSharedNames(
				ctx,
				compose,
				row?.content ?? "",
			)) {
				names.add(name.toLowerCase());
			}
		}
	} else {
		const routed = new Set(
			(await routedServices(ctx, compose)).map((name) =>
				withoutSuffix(compose, name),
			),
		);
		for (const key of compose.services ?? []) {
			const lower = key.toLowerCase();
			if (routed.has(withoutSuffix(compose, lower))) names.add(lower);
		}
	}
	return [...names].slice(0, MAX_NAMES);
};
