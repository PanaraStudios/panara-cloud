import { NETWORK_NAME } from "../../lib/constants";
import type { RoutingDomain } from "./routing";

// Loose compose spec shape: only what routing touches.
export type ComposeLabels = string[] | Record<string, string>;
export type ComposeNetworks = string[] | Record<string, unknown>;
export type ComposeService = {
	labels?: ComposeLabels;
	networks?: ComposeNetworks;
	network_mode?: string;
	deploy?: { labels?: ComposeLabels; [key: string]: unknown };
	[key: string]: unknown;
};
export type ComposeSpec = {
	services?: Record<string, ComposeService>;
	networks?: Record<string, unknown>;
	[key: string]: unknown;
};

export type ComposeRoutingInput = {
	appName: string;
	composeType: "docker-compose" | "stack";
	domains: RoutingDomain[];
	// Isolated deployments route over their own network instead of
	// panara-cloud-network.
	isolatedNetwork?: string;
};

const ENABLE_LABEL = "traefik.enable=true";
const REDIRECT_MIDDLEWARE = "redirect-to-https@file";

const NETWORK_LABEL: Record<ComposeRoutingInput["composeType"], string> = {
	"docker-compose": "traefik.docker.network",
	stack: "traefik.swarm.network",
};

const PREFIX_MIDDLEWARES = ["stripprefix", "addprefix"] as const;
type PrefixMiddleware = (typeof PREFIX_MIDDLEWARES)[number];

const middlewareName = (
	kind: PrefixMiddleware,
	appName: string,
	domainId: string,
) => `${kind}-${appName}-${domainId}`;

const isSubPath = (path: string | undefined): path is string =>
	Boolean(path) && path !== "/";

// The path middlewares a domain needs, with the setting that defines each.
const prefixMiddlewares = (appName: string, domain: RoutingDomain) => {
	const found: { name: string; setting: string }[] = [];
	if (domain.stripPath && isSubPath(domain.path)) {
		found.push({
			name: middlewareName("stripprefix", appName, domain.id),
			setting: `stripprefix.prefixes=${domain.path}`,
		});
	}
	if (isSubPath(domain.internalPath)) {
		found.push({
			name: middlewareName("addprefix", appName, domain.id),
			setting: `addprefix.prefix=${domain.internalPath}`,
		});
	}
	return found;
};

const routeRule = (domain: RoutingDomain) => {
	const host = `Host(\`${domain.host}\`)`;
	return isSubPath(domain.path)
		? `${host} && PathPrefix(\`${domain.path}\`)`
		: host;
};

const tlsSetting = (domain: RoutingDomain): string | undefined => {
	switch (domain.certificateType) {
		case "letsencrypt":
			return "tls.certresolver=letsencrypt";
		case "custom":
			return domain.customCertResolver
				? `tls.certresolver=${domain.customCertResolver}`
				: undefined;
		case "none":
			return domain.https ? "tls=true" : undefined;
		default:
			return undefined;
	}
};

// Traefik router, service and middleware labels for one domain of a compose
// service.
export const createDomainLabels = (
	appName: string,
	domain: RoutingDomain,
	entrypoint: string,
): string[] => {
	const router = `${appName}-${domain.id}-${entrypoint}`;
	const custom = Boolean(domain.customEntrypoint);
	// Plain http with https on: this router only redirects, so it gets none
	// of the domain's own middlewares.
	const redirectOnly = entrypoint === "web" && domain.https && !custom;
	const prefixes = prefixMiddlewares(appName, domain);
	const chain = redirectOnly
		? [REDIRECT_MIDDLEWARE]
		: [...prefixes.map((m) => m.name), ...domain.middlewares];
	// Middlewares are declared once, on the web (or custom) router's labels.
	const declared =
		entrypoint === "web" || custom
			? prefixes.map((m) => `traefik.http.middlewares.${m.name}.${m.setting}`)
			: [];
	const terminatesTls = entrypoint === "websecure" || (custom && domain.https);
	const tls = terminatesTls ? tlsSetting(domain) : undefined;
	const on = (setting: string) => `traefik.http.routers.${router}.${setting}`;
	return [
		on(`rule=${routeRule(domain)}`),
		on(`entrypoints=${entrypoint}`),
		`traefik.http.services.${router}.loadbalancer.server.port=${domain.port}`,
		on(`service=${router}`),
		...declared,
		...(chain.length > 0 ? [on(`middlewares=${chain.join(",")}`)] : []),
		...(tls ? [on(tls)] : []),
	];
};

// Every label an earlier run of addDomainsToCompose may have written for
// these domains.
const ownedBy = (appName: string, domainIds: string[]) => {
	const prefixes = domainIds.flatMap((id) => [
		`traefik.http.routers.${appName}-${id}-`,
		`traefik.http.services.${appName}-${id}-`,
		...PREFIX_MIDDLEWARES.map(
			(kind) =>
				`traefik.http.middlewares.${middlewareName(kind, appName, id)}.`,
		),
	]);
	return (label: string) => prefixes.some((prefix) => label.startsWith(prefix));
};

const dropLabels = (
	holder: { labels?: ComposeLabels },
	drop: (label: string) => boolean,
) => {
	const { labels } = holder;
	holder.labels = Array.isArray(labels)
		? labels.filter((label) => !drop(label))
		: labels &&
			Object.fromEntries(Object.entries(labels).filter(([key]) => !drop(key)));
};

const routingLabels = (service: ComposeService, isStack: boolean) => {
	if (!isStack) {
		service.labels ??= [];
		return service.labels;
	}
	service.deploy ??= {};
	service.deploy.labels ??= [];
	return service.deploy.labels;
};

const writeRouting = (
	labels: ComposeLabels,
	routes: string[],
	networkLabel: string,
	network: string,
) => {
	if (Array.isArray(labels)) {
		const networkEntry = `${networkLabel}=${network}`;
		labels.unshift(
			...(labels.includes(networkEntry) ? [] : [networkEntry]),
			...routes,
			...(labels.includes(ENABLE_LABEL) ? [] : [ENABLE_LABEL]),
		);
		return;
	}
	labels["traefik.enable"] = "true";
	labels[networkLabel] = network;
	for (const route of routes) {
		const at = route.indexOf("=");
		labels[route.slice(0, at)] = route.slice(at + 1);
	}
};

const routedService = (spec: ComposeSpec, domain: RoutingDomain) => {
	const name = domain.serviceName;
	if (!name) {
		throw new Error(`Domain "${domain.host}" is missing a service name`);
	}
	const service = spec.services?.[name];
	if (!service) {
		throw new Error(
			`Domain "${domain.host}" is attached to service "${name}" which does not exist in the compose`,
		);
	}
	return service;
};

const joinsNetwork = (networks: ComposeNetworks | undefined, name: string) =>
	Array.isArray(networks)
		? networks.includes(name)
		: Boolean(networks && typeof networks === "object" && name in networks);

export const addNetworkToService = (
	networks: ComposeNetworks | undefined,
	networkName = NETWORK_NAME,
): ComposeNetworks => {
	const joined = networks ?? [];
	for (const name of [networkName, "default"]) {
		if (joinsNetwork(joined, name)) continue;
		if (Array.isArray(joined)) joined.push(name);
		else joined[name] = {};
	}
	return joined;
};

export const addExternalNetworkToRoot = (
	networks: Record<string, unknown> | undefined,
	networkName = NETWORK_NAME,
): Record<string, unknown> => ({
	...networks,
	[networkName]: { external: true },
});

export const usesNetwork = (spec: ComposeSpec, name: string) =>
	Object.values(spec.services ?? {}).some((service) =>
		joinsNetwork(service?.networks, name),
	);

// Works on an already parsed spec: adds Traefik labels
// for each domain to its service (deploy.labels for stacks), joins routed
// services to panara-cloud-network and declares it external. Mutates and returns
// `spec`. Throws when a domain names a missing service.
export const addDomainsToCompose = (
	spec: ComposeSpec,
	input: ComposeRoutingInput,
): ComposeSpec => {
	const { appName, domains } = input;
	const isStack = input.composeType === "stack";
	const shared = !input.isolatedNetwork;
	const network = input.isolatedNetwork ?? NETWORK_NAME;
	if (domains.length > 0) {
		const stale = ownedBy(
			appName,
			domains.map((domain) => domain.id),
		);
		for (const service of Object.values(spec.services ?? {})) {
			if (!isStack) dropLabels(service, stale);
			else if (service.deploy) dropLabels(service.deploy, stale);
		}
	}
	for (const domain of domains) {
		if (!domain.enabled) {
			// The service stays reachable on the shared network, ready for the
			// domain to be switched back on.
			const service = domain.serviceName
				? spec.services?.[domain.serviceName]
				: undefined;
			if (shared && service && !service.network_mode) {
				service.networks = addNetworkToService(service.networks);
			}
			continue;
		}
		const service = routedService(spec, domain);
		const entrypoints = domain.customEntrypoint
			? [domain.customEntrypoint]
			: domain.https
				? ["web", "websecure"]
				: ["web"];
		writeRouting(
			routingLabels(service, isStack),
			entrypoints.flatMap((entrypoint) =>
				createDomainLabels(appName, domain, entrypoint),
			),
			NETWORK_LABEL[input.composeType],
			network,
		);
		if (shared) service.networks = addNetworkToService(service.networks);
	}
	if (shared && usesNetwork(spec, NETWORK_NAME)) {
		spec.networks = addExternalNetworkToRoot(spec.networks);
	}
	return spec;
};
