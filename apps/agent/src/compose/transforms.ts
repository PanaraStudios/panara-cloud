import { stringify } from "yaml";
import { parseYaml } from "../../../../packages/backend/convex/lib/boundedYaml";
import {
	addDomainsToCompose,
	addNetworkToService,
	type ComposeSpec,
	type RoutingDomain,
	usesNetwork,
} from "../infra/traefik";
import { NETWORK_NAME } from "../lib/constants";
import { panaraCloudLabels } from "../lib/swarm";

export type { ComposeSpec };
export type ComposeService = NonNullable<ComposeSpec["services"]>[string];
type Labels = ComposeService["labels"];

export type ComposeType = "docker-compose" | "stack";

export type ServiceNetworkConfig = {
	serviceName: string;
	// Docker network names.
	networks: string[];
	detachPanaraCloudNetwork: boolean;
};

export type ResolveInput = {
	composeId: string;
	name: string;
	appName: string;
	composeType: ComposeType;
	organizationId: string;
	projectId: string;
	environmentId: string;
	randomize: boolean;
	suffix: string;
	isolatedDeployment: boolean;
	isolatedDeploymentsVolume: boolean;
	domains: RoutingDomain[];
	serviceNetworks: ServiceNetworkConfig[];
};

export const parseCompose = (text: string): ComposeSpec => {
	const spec = parseYaml(text, { merge: true });
	if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
		throw new Error("The compose file is empty or not a YAML mapping");
	}
	return spec as ComposeSpec;
};

export const stringifyCompose = (spec: ComposeSpec): string =>
	stringify(spec, { lineWidth: 1000 });

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

const renameKeys = <T>(
	record: Record<string, T>,
	rename: (key: string) => string,
): Record<string, T> =>
	Object.fromEntries(
		Object.entries(record).map(([key, value]) => [rename(key), value]),
	);

const mapServices = (
	spec: ComposeSpec,
	fn: (service: ComposeService, name: string) => void,
) => {
	for (const [name, service] of Object.entries(spec.services ?? {})) {
		if (service) fn(service, name);
	}
};

// Suffixes service names and the references to them (depends_on,
// container_name, links, extends, volumes_from, `network_mode: service:x`),
// so no reference is left dangling.
export const addSuffixToServiceNames = (
	spec: ComposeSpec,
	suffix: string,
): ComposeSpec => {
	if (!spec.services) return spec;
	const withSuffix = (name: string) => `${name}-${suffix}`;
	mapServices(spec, (service) => {
		const dependsOn = service.depends_on;
		if (Array.isArray(dependsOn)) {
			service.depends_on = dependsOn.map((dep) => withSuffix(String(dep)));
		} else if (isRecord(dependsOn)) {
			service.depends_on = renameKeys(dependsOn, withSuffix);
		}
		if (typeof service.container_name === "string") {
			service.container_name = withSuffix(service.container_name);
		}
		if (Array.isArray(service.links)) {
			service.links = service.links.map((link) => {
				const [target, alias] = String(link).split(":");
				return alias
					? `${withSuffix(target ?? "")}:${alias}`
					: withSuffix(String(link));
			});
		}
		if (typeof service.extends === "string") {
			service.extends = withSuffix(service.extends);
		} else if (
			isRecord(service.extends) &&
			typeof service.extends.service === "string"
		) {
			service.extends = {
				...service.extends,
				service: withSuffix(service.extends.service),
			};
		}
		if (Array.isArray(service.volumes_from)) {
			service.volumes_from = service.volumes_from.map((entry) => {
				const value = String(entry);
				if (value.startsWith("container:")) return value;
				const [target, ...mode] = value.split(":");
				return [withSuffix(target ?? ""), ...mode].join(":");
			});
		}
		if (
			typeof service.network_mode === "string" &&
			service.network_mode.startsWith("service:")
		) {
			service.network_mode = `service:${withSuffix(service.network_mode.slice(8))}`;
		}
	});
	spec.services = renameKeys(spec.services, withSuffix);
	return spec;
};

// Named volumes only: bind mounts (./, /, ~) and variables are left alone.
const suffixVolumeEntry = (volume: unknown, suffix: string): unknown => {
	if (typeof volume === "string") {
		const [source, ...rest] = volume.split(":");
		const remainder = rest.join(":");
		if (!source || !remainder || /^[./~$]/.test(source)) return volume;
		const [base, ...sub] = source.split("/");
		return sub.length > 0
			? `${base}-${suffix}/${sub.join("/")}:${remainder}`
			: `${source}-${suffix}:${remainder}`;
	}
	if (
		isRecord(volume) &&
		volume.type === "volume" &&
		typeof volume.source === "string" &&
		volume.source
	) {
		return { ...volume, source: `${volume.source}-${suffix}` };
	}
	return volume;
};

export const addSuffixToAllVolumes = (
	spec: ComposeSpec,
	suffix: string,
): ComposeSpec => {
	if (isRecord(spec.volumes)) {
		spec.volumes = renameKeys(spec.volumes, (key) => `${key}-${suffix}`);
	}
	mapServices(spec, (service) => {
		if (Array.isArray(service.volumes)) {
			service.volumes = service.volumes.map((volume) =>
				suffixVolumeEntry(volume, suffix),
			);
		}
	});
	return spec;
};

export const addSuffixToAllNetworks = (
	spec: ComposeSpec,
	suffix: string,
): ComposeSpec => {
	const rename = (key: string) =>
		key === NETWORK_NAME || key === "default" ? key : `${key}-${suffix}`;
	if (isRecord(spec.networks)) {
		spec.networks = renameKeys(spec.networks, rename);
	}
	mapServices(spec, (service) => {
		if (Array.isArray(service.networks)) {
			service.networks = service.networks.map((name) => rename(String(name)));
		} else if (isRecord(service.networks)) {
			service.networks = renameKeys(service.networks, rename);
		}
	});
	return spec;
};

const suffixReferences = (
	spec: ComposeSpec,
	key: "configs" | "secrets",
	suffix: string,
): ComposeSpec => {
	const root = spec[key];
	if (isRecord(root)) {
		spec[key] = renameKeys(root, (name) => `${name}-${suffix}`);
	}
	mapServices(spec, (service) => {
		const refs = service[key];
		if (!Array.isArray(refs)) return;
		service[key] = refs.map((ref) => {
			if (typeof ref === "string") return `${ref}-${suffix}`;
			if (isRecord(ref) && typeof ref.source === "string") {
				return { ...ref, source: `${ref.source}-${suffix}` };
			}
			return ref;
		});
	});
	return spec;
};

// Randomizes a compose file: suffixes services, volumes, networks, configs and
// secrets so two copies of a compose file can share a host.
export const addSuffixToAllProperties = (
	spec: ComposeSpec,
	suffix: string,
): ComposeSpec => {
	addSuffixToServiceNames(spec, suffix);
	addSuffixToAllVolumes(spec, suffix);
	addSuffixToAllNetworks(spec, suffix);
	suffixReferences(spec, "configs", suffix);
	suffixReferences(spec, "secrets", suffix);
	return spec;
};

// Isolated deployment: every service joins an external network
// named after the app (created by the deploy), so services of different
// compose projects cannot reach each other over panara-cloud-network.
export const addIsolatedNetwork = (
	spec: ComposeSpec,
	appName: string,
	suffixVolumes: boolean,
): ComposeSpec => {
	const declared = isRecord(spec.networks) ? spec.networks : {};
	spec.networks = { ...declared, [appName]: { name: appName, external: true } };
	mapServices(spec, (service) => {
		if (service.network_mode) return;
		const joined = service.networks;
		if (Array.isArray(joined)) {
			if (!joined.includes(appName)) joined.push(appName);
		} else if (joined) {
			joined[appName] = {};
		} else {
			service.networks = [appName];
		}
	});
	if (suffixVolumes) addSuffixToAllVolumes(spec, appName);
	return spec;
};

// Everything before the first `=`. An entry without one loses its last
// character, as it always has; only exact key matches are replaced.
const labelKey = (entry: string) => entry.slice(0, entry.indexOf("="));

const setLabels = (current: Labels, labels: Record<string, string>): Labels => {
	if (current && !Array.isArray(current)) return { ...current, ...labels };
	const others = (current ?? []).filter(
		(entry) => !Object.hasOwn(labels, labelKey(entry)),
	);
	const added = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
	return [...others, ...added];
};

// docker compose interpolates `$`; user-typed names must stay literal.
const literal = (labels: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(labels).map(([key, value]) => [
			key,
			value.replaceAll("$", "$$$$"),
		]),
	);

export const applyPanaraCloudLabels = (
	spec: ComposeSpec,
	input: Pick<
		ResolveInput,
		| "composeId"
		| "name"
		| "composeType"
		| "organizationId"
		| "projectId"
		| "environmentId"
	>,
): ComposeSpec => {
	const shared = panaraCloudLabels({
		organizationId: input.organizationId,
		projectId: input.projectId,
		environmentId: input.environmentId,
		serviceKind: "compose",
		serviceId: input.composeId,
		serviceName: input.name,
	});
	mapServices(spec, (service, serviceName) => {
		const labels = literal({
			...shared,
			"panara-cloud.compose.service": serviceName,
		});
		service.labels = setLabels(service.labels, labels);
		if (input.composeType !== "stack") return;
		service.deploy ??= {};
		service.deploy.labels = setLabels(service.deploy.labels, labels);
	});
	return spec;
};

const SHARED_ROUTE_LABELS = new Set(
	["traefik.docker.network", "traefik.swarm.network"].map(
		(label) => `${label}=${NETWORK_NAME}`,
	),
);

const withoutSharedRoute = (labels: Labels): Labels =>
	Array.isArray(labels)
		? labels.filter((label) => !SHARED_ROUTE_LABELS.has(label))
		: labels;

const leaveSharedNetwork = (service: ComposeService) => {
	const gone = new Set([NETWORK_NAME, "default"]);
	if (Array.isArray(service.networks)) {
		service.networks = service.networks.filter((name) => !gone.has(name));
	} else if (isRecord(service.networks)) {
		for (const name of gone) delete service.networks[name];
	}
	service.labels = withoutSharedRoute(service.labels);
	if (service.deploy?.labels) {
		service.deploy.labels = withoutSharedRoute(service.deploy.labels);
	}
};

// Top-level declarations: the extra networks, and panara-cloud-network
// unless the stack is isolated, are external and declared while some
// service uses them; panara-cloud-network is dropped once none does.
const declareNetworks = (
	spec: ComposeSpec,
	extra: Iterable<string>,
	isolated: boolean,
) => {
	const declared = isRecord(spec.networks) ? { ...spec.networks } : {};
	if (!isolated && !usesNetwork(spec, NETWORK_NAME)) {
		delete declared[NETWORK_NAME];
	}
	for (const name of isolated ? extra : [NETWORK_NAME, ...extra]) {
		if (usesNetwork(spec, name)) declared[name] = { external: true };
	}
	if (Object.keys(declared).length > 0) spec.networks = declared;
	else delete spec.networks;
};

// Joins services to their extra networks (optionally detaching them from
// panara-cloud-network) and declares the networks in use at the top level.
export const applyServiceNetworks = (
	spec: ComposeSpec,
	configs: ServiceNetworkConfig[],
	isolated: boolean,
): ComposeSpec => {
	const extra = new Set<string>();
	for (const { serviceName, networks, detachPanaraCloudNetwork } of configs) {
		const service = spec.services?.[serviceName];
		if (!service) continue;
		for (const name of networks) {
			service.networks = addNetworkToService(service.networks, name);
			extra.add(name);
		}
		if (detachPanaraCloudNetwork) leaveSharedNetwork(service);
	}
	declareNetworks(spec, extra, isolated);
	return spec;
};

// Collision handling as the next deploy applies it: isolated deployments
// get their own network, otherwise `randomize` suffixes every name.
export const applyCollisionTransforms = (
	spec: ComposeSpec,
	input: Pick<
		ResolveInput,
		| "appName"
		| "randomize"
		| "suffix"
		| "isolatedDeployment"
		| "isolatedDeploymentsVolume"
	>,
): ComposeSpec => {
	if (input.isolatedDeployment) {
		return addIsolatedNetwork(
			spec,
			input.appName,
			input.isolatedDeploymentsVolume,
		);
	}
	if (input.randomize && input.suffix) {
		return addSuffixToAllProperties(spec, input.suffix);
	}
	return spec;
};

// Services one-shot by design: others wait for them to exit successfully.
const completionDependencies = (spec: ComposeSpec): Set<string> => {
	const names = new Set<string>();
	for (const service of Object.values(spec.services ?? {})) {
		const dependsOn = service?.depends_on;
		if (!isRecord(dependsOn)) continue;
		for (const [name, options] of Object.entries(dependsOn)) {
			if (
				isRecord(options) &&
				options.condition === "service_completed_successfully"
			) {
				names.add(name);
			}
		}
	}
	return names;
};

// Docker's default `restart: "no"` leaves a service down after a reboot or a
// Docker restart, which users don't expect from a deployed app. Swarm stacks
// restart by default (deploy.restart_policy) and are left alone, as are
// services that set a policy of their own and one-shot jobs, which would
// otherwise run in a loop.
export const applyDefaultRestartPolicy = (
	spec: ComposeSpec,
	composeType: ComposeType,
): ComposeSpec => {
	if (composeType !== "docker-compose") return spec;
	const oneShot = completionDependencies(spec);
	mapServices(spec, (service, serviceName) => {
		if (service.restart !== undefined) return;
		if (isRecord(service.deploy) && service.deploy.restart_policy !== undefined)
			return;
		if (oneShot.has(serviceName)) return;
		service.restart = "unless-stopped";
	});
	return spec;
};

// Resolves the compose file to deploy: collision transforms, Traefik labels for
// the domains, Panara Cloud labels and extra service networks. Returns a new spec.
// Domains and service networks name a service as it was when they were
// saved: switching "Randomize names" on or off afterwards renames it
// (`web` <-> `web-<suffix>`). Follows that rename so the next deploy keeps
// routing instead of failing, and only that: with randomize on, every
// service carries the suffix, so a plain name can only mean its suffixed
// one; with it off, only a generated suffix (8 hex digits) is taken back
// off, so a service a user named `worker-api` is never read as `worker`.
export const followSuffixRename = (
	spec: ComposeSpec,
	name: string | undefined,
	input: Pick<ResolveInput, "randomize" | "suffix" | "isolatedDeployment">,
): string | undefined => {
	const services = spec.services ?? {};
	const { suffix } = input;
	if (!name || !suffix || name in services) return name;
	if (input.randomize && !input.isolatedDeployment) {
		return `${name}-${suffix}` in services ? `${name}-${suffix}` : name;
	}
	if (!/^[0-9a-f]{8}$/.test(suffix) || !name.endsWith(`-${suffix}`)) {
		return name;
	}
	const plain = name.slice(0, -suffix.length - 1);
	return plain in services ? plain : name;
};

export const resolveComposeSpec = (
	source: ComposeSpec,
	input: ResolveInput,
): ComposeSpec => {
	const spec = applyCollisionTransforms(structuredClone(source), input);
	const follow = (name: string | undefined) =>
		followSuffixRename(spec, name, input);
	addDomainsToCompose(spec, {
		appName: input.appName,
		composeType: input.composeType,
		domains: input.domains.map((domain) => ({
			...domain,
			serviceName: follow(domain.serviceName),
		})),
		isolatedNetwork: input.isolatedDeployment ? input.appName : undefined,
	});
	applyPanaraCloudLabels(spec, input);
	applyDefaultRestartPolicy(spec, input.composeType);
	applyServiceNetworks(
		spec,
		input.serviceNetworks.map((config) => ({
			...config,
			serviceName: follow(config.serviceName) ?? config.serviceName,
		})),
		input.isolatedDeployment,
	);
	return spec;
};

// Service names as the domain picker must reference them (after
// randomization; isolated deployments keep their names).
export const listServices = (
	source: ComposeSpec,
	input: Pick<
		ResolveInput,
		| "appName"
		| "randomize"
		| "suffix"
		| "isolatedDeployment"
		| "isolatedDeploymentsVolume"
	>,
): string[] =>
	Object.keys(
		applyCollisionTransforms(structuredClone(source), input).services ?? {},
	);
