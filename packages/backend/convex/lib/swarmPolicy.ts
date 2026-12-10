import { ConvexError, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { assertNetworksJoinable } from "../infra/networks";
import { isAppNameInUse } from "./appNames";
import {
	type LogDriverSetting,
	logDriverError,
	logDriverTrustError,
	logOptionError,
	logOptionTrustError,
	normalizeSwarmHealthCheck,
	SAFE_LOG_DRIVER_NAMES,
	type SwarmHealthCheck,
	sameHealthCheck,
	sameLogDriver,
	shmSizeError,
} from "./dockerSwarm";
import { isReservedName, isTrustedRequester } from "./hostPolicy";
import { resolvePermissions } from "./permissions";
import type { swarmSettingsValidator } from "./serviceSettings";

type SwarmSettings = Partial<Infer<typeof swarmSettingsValidator>> & {
	shmSize?: string | null;
	logDriverSwarm?: LogDriverSetting | null;
};

type StoredSwarmSettings = {
	logDriverSwarm?: LogDriverSetting | null;
	healthCheckSwarm?: SwarmHealthCheck | null;
};

const PANARA_CLOUD_NETWORK = "panara-cloud-network";
const SAFE_LOG_DRIVER_NAME_SET: ReadonlySet<string> = new Set(
	SAFE_LOG_DRIVER_NAMES,
);

// An import should not fail the rest of the project because of one service's
// log driver: what the importer cannot set, or what is malformed, is skipped
// with a warning.
export const adjustImportedLogDriver = async (
	ctx: QueryCtx,
	organizationId: string,
	serviceName: string,
	driver: LogDriverSetting | null | undefined,
): Promise<{ driver?: LogDriverSetting; warnings: string[] }> => {
	if (!driver) return { warnings: [] };
	const name = driver.Name?.trim() ?? "";
	const filled = (driver.Options ?? []).filter(
		(option) => option.key.trim() || option.value.trim(),
	);
	if (!name) {
		return {
			warnings: filled.length
				? [`"${serviceName}" log driver options without a driver were skipped.`]
				: [],
		};
	}
	const trusted = await isTrustedRequester(ctx, organizationId);
	if (!SAFE_LOG_DRIVER_NAME_SET.has(name) && !trusted) {
		return {
			warnings: [
				`"${serviceName}" log driver ${name} was skipped. json-file, local, and none can be set after import.`,
			],
		};
	}
	const warnings: string[] = [];
	const seen = new Set<string>();
	const options = filled.flatMap((option) => {
		const key = option.key.trim();
		if (!option.value.trim()) {
			warnings.push(
				`"${serviceName}" log driver option ${key} had no value and was skipped.`,
			);
			return [];
		}
		const problem =
			logOptionError(option) ??
			(trusted ? null : logOptionTrustError(option)) ??
			(seen.has(key) ? `Log driver option ${key} is set twice` : null);
		if (problem) {
			warnings.push(
				`"${serviceName}" log driver option ${key || "(no name)"} was skipped: ${problem}.`,
			);
			return [];
		}
		seen.add(key);
		return [option];
	});
	const adjusted = {
		Name: driver.Name,
		...(options.length > 0 ? { Options: options } : {}),
	};
	const problem = logDriverError(adjusted);
	if (problem) {
		return {
			warnings: [
				...warnings,
				`"${serviceName}" log driver ${name} was skipped: ${problem}.`,
			],
		};
	}
	return { driver: adjusted, warnings };
};

// Host ports Panara Cloud's own edge depends on: SSH (the agent reaches
// servers over it) and Traefik's public entrypoints, on every server.
// (Traefik's dashboard, 8080, binds to loopback only.)
const RESERVED_PORTS: ReadonlySet<number> = new Set([22, 80, 443]);
// The panel's own ports on the Panara Cloud server (install.sh defaults:
// panel, Convex, Convex site, dashboard, live endpoint).
const PANEL_HOST_PORTS: ReadonlySet<number> = new Set([
	3000, 3210, 3211, 6791, 7100,
]);

// Services publish only ports the platform does not serve itself, whatever
// the publish mode, and whoever asks: a Swarm ingress publication of 443
// would take the panel's traffic.
export const assertPublishedPortAllowed = (
	port: number | undefined,
	serverId: Id<"servers"> | undefined,
) => {
	if (port === undefined) return;
	if (
		RESERVED_PORTS.has(port) ||
		(serverId === undefined && PANEL_HOST_PORTS.has(port))
	) {
		throw new ConvexError(`Port ${port} is managed by Panara Cloud`);
	}
};

// Labels that Traefik's docker provider turns into routers, or that
// Panara Cloud uses to recognize its own containers.
const isReservedLabel = (key: string) => {
	const name = key.trim().toLowerCase();
	return name.startsWith("traefik.") || isReservedName(name);
};

// Checks the swarm settings a member may set on an application or
// database. Routing goes through domains (which check host ownership), and
// a service joins only panara-cloud-network or its organization's overlay
// networks on its own server. The instance administrator keeps full
// control of root organization services, except for the reserved ports.
// Every save path calls this. Shared memory, the log driver and a pasted
// health check are checked here, and the health check comes back in the
// shape Docker accepts (a blank test comes back unset).
export const assertSwarmSettingsAllowed = async (
	ctx: QueryCtx,
	organizationId: string,
	serverId: Id<"servers"> | undefined,
	settings: SwarmSettings,
	// A database save resends every setting. An unchanged driver or health
	// check is the stored value, not a new request, so it stays allowed.
	stored?: StoredSwarmSettings,
): Promise<SwarmSettings> => {
	for (const port of settings.endpointSpecSwarm?.Ports ?? []) {
		assertPublishedPortAllowed(port.PublishedPort, serverId);
	}
	if (settings.shmSize) {
		const problem = shmSizeError(settings.shmSize);
		if (problem) throw new ConvexError(problem);
	}
	if (settings.logDriverSwarm) {
		const problem = logDriverError(settings.logDriverSwarm);
		if (problem) throw new ConvexError(problem);
		const unchanged =
			stored !== undefined &&
			sameLogDriver(settings.logDriverSwarm, stored.logDriverSwarm);
		const limited = logDriverTrustError(settings.logDriverSwarm);
		if (
			limited &&
			!unchanged &&
			!(await isTrustedRequester(ctx, organizationId))
		) {
			throw new ConvexError(limited);
		}
	}
	let healthCheckSwarm = settings.healthCheckSwarm;
	if (settings.healthCheckSwarm !== undefined) {
		const unchanged =
			stored !== undefined &&
			sameHealthCheck(settings.healthCheckSwarm, stored.healthCheckSwarm);
		if (!unchanged) {
			try {
				healthCheckSwarm = normalizeSwarmHealthCheck(settings.healthCheckSwarm);
			} catch (error) {
				throw new ConvexError(
					error instanceof Error ? error.message : "Invalid health check",
				);
			}
		}
	}
	if (
		(settings.labelsSwarm?.length || settings.networkSwarm?.length) &&
		!(await isTrustedRequester(ctx, organizationId))
	) {
		for (const { key } of settings.labelsSwarm ?? []) {
			if (isReservedLabel(key)) {
				throw new ConvexError(
					`Label ${key.trim()} is reserved; add a domain to route traffic to this service`,
				);
			}
		}
		for (const { Target, Aliases } of settings.networkSwarm ?? []) {
			// Docker's DNS answers for an alias on every network the service
			// joins, panara-cloud-network included, where the panel's own
			// services and Traefik's upstreams are found by name.
			for (const alias of Aliases ?? []) {
				const name = alias.trim().toLowerCase();
				if (name && (await isAppNameInUse(ctx, name))) {
					throw new ConvexError(
						`Network alias ${alias.trim()} is reserved for Panara Cloud or is the name of a service; choose another alias`,
					);
				}
			}
			const target = Target?.trim() ?? "";
			if (target === PANARA_CLOUD_NETWORK) continue;
			const networks = target
				? await ctx.db
						.query("networks")
						.withIndex("by_serverId_and_name", (q) =>
							q.eq("serverId", serverId).eq("name", target),
						)
						.take(10)
				: [];
			const own = networks.find(
				(network) =>
					network.organizationId === organizationId &&
					network.driver === "overlay",
			);
			if (!own) {
				throw new ConvexError(
					`Network ${target || "(empty)"} is not an overlay network of this organization on the service's server`,
				);
			}
			await assertNetworksJoinable(
				ctx,
				await resolvePermissions(ctx, organizationId),
				[own],
			);
		}
	}
	return settings.healthCheckSwarm === undefined
		? settings
		: { ...settings, healthCheckSwarm };
};

// Explicit swarm targets replace the picker's networks, so a save that
// leaves none puts the service on the networks the picker has stored under
// them. Nobody was asked about those while the targets were in effect, so
// whoever removes the targets must be able to join them. Every save that
// can leave `networkSwarm` empty calls this with the value it will store.
export const assertUncoveredNetworksJoinable = async (
	ctx: QueryCtx,
	service: {
		organizationId: string;
		serverId?: Id<"servers">;
		networkIds?: Id<"networks">[];
		networkSwarm?: unknown[];
	},
	networkSwarm: unknown[] | undefined,
) => {
	if (!service.networkSwarm?.length || networkSwarm?.length) return;
	const uncovered: Doc<"networks">[] = [];
	for (const networkId of service.networkIds ?? []) {
		const network = await ctx.db.get("networks", networkId);
		if (
			network &&
			network.driver === "overlay" &&
			network.serverId === service.serverId
		) {
			uncovered.push(network);
		}
	}
	if (uncovered.length === 0) return;
	await assertNetworksJoinable(
		ctx,
		await resolvePermissions(ctx, service.organizationId),
		uncovered,
	);
};
