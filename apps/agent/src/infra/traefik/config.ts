import { stringify } from "yaml";
import { parseYaml } from "../../../../../packages/backend/convex/lib/boundedYaml";
import { VIA_MIDDLEWARE } from "../../../../../packages/backend/convex/lib/composePolicy";
import type { Host } from "../../host/types";
import { NETWORK_NAME, paths } from "../../lib/constants";
import { removeHostPath } from "../shell";
import type {
	CertificateType,
	FileConfig,
	HttpMiddleware,
	HttpRouter,
	HttpService,
	MainTraefikConfig,
} from "./types";

export const TRAEFIK_VERSION = process.env.TRAEFIK_VERSION || "3.8.0";
export const TRAEFIK_IMAGE = `traefik:v${TRAEFIK_VERSION}`;
export const TRAEFIK_PORT = Number(process.env.TRAEFIK_PORT) || 80;
export const TRAEFIK_SSL_PORT = Number(process.env.TRAEFIK_SSL_PORT) || 443;
export const TRAEFIK_HTTP3_PORT = Number(process.env.TRAEFIK_HTTP3_PORT) || 443;
export const TRAEFIK_DASHBOARD_PORT = 8080;

// Traefik sees the dynamic directory at the same path as the host, so the
// certificate paths written into YAML resolve on both sides.
export const CONTAINER_DYNAMIC_PATH = paths.traefikDynamic;
export const MAIN_CONFIG_PATH = `${paths.traefik}/traefik.yml`;
export const MIDDLEWARES_PATH = `${paths.traefikDynamic}/middlewares.yml`;
export const PANEL_CONFIG_PATH = `${paths.traefikDynamic}/panara-cloud.yml`;
export const ACME_PATH = `${paths.traefikDynamic}/acme.json`;

// Headers that tell a service how a request reached it. Every entry point
// removes them from what it receives, and Traefik runs an entry point's
// middlewares before any router's, so a service sees only the values a
// router of the panel's sets: X-Panara-Via on the routers to the panel's web
// service, whose value proves to it that the request came through Traefik.
// A middleware named by an entry point must exist, or every router on that
// entry point fails, so this file is written before the main config names
// it and the file browser can't reach it.
export const INTERNAL_HEADERS = [
	"X-Panara-Via",
	"X-Panara-Edge",
	"X-Panara-Edge-Verified",
] as const;
export const STRIP_INTERNAL_MIDDLEWARE = "panara-cloud-strip-internal";
const STRIP_INTERNAL_REF = `${STRIP_INTERNAL_MIDDLEWARE}@file`;
export const INTERNAL_HEADERS_FILE = "__internal-headers.yml";
export const INTERNAL_HEADERS_PATH = `${paths.traefikDynamic}/${INTERNAL_HEADERS_FILE}`;

// The via secret is written by the installer (or by the agent on a panel
// updated from the UI) and read on the host, so it never passes through
// Convex. Its middleware has a file of its own, out of the file browser's
// reach; no domain or container label may name it (lib/composePolicy.ts).
export { VIA_MIDDLEWARE };
// Both names must match MANAGED_TRAEFIK_FILES in
// packages/backend/convex/infra/traefikDashboard.ts.
export const VIA_CONFIG_FILE = "__panel-via.yml";
export const VIA_CONFIG_PATH = `${paths.traefikDynamic}/${VIA_CONFIG_FILE}`;
export const VIA_SECRET_PATH = `${paths.base}/secrets/via-secret`;
const VIA_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

// Where Traefik reaches the panel UI on panara-cloud-network.
export const PANEL_SERVICE_URL =
	process.env.PANARA_CLOUD_PANEL_URL || "http://panara-cloud-web:3000";

// On a panel domain, browsers reach Convex and the agent's live endpoint on
// the panel's own origin (one certificate, no mixed content). The production
// stack sets these upstreams; without them only the UI is routed.
export type PanelPathRoute = {
	name: string;
	prefix: string;
	url: string;
	stripPrefix: boolean;
	inert?: boolean;
};

// The Convex backend serves a stored file with the content type it was
// uploaded with and nothing else, so an uploaded HTML page opened through
// the panel's address would run as the panel. No page is ever loaded from
// the backend, so everything it answers there is marked as a download that
// runs nothing; images and fetches are not affected by these headers.
const INERT_MIDDLEWARE = "panara-cloud-inert-response";
const INERT_RESPONSE_HEADERS = {
	"Content-Security-Policy": "sandbox; default-src 'none'",
	"X-Content-Type-Options": "nosniff",
	"Content-Disposition": "attachment",
};

export const panelPathRoutes = (
	env: NodeJS.ProcessEnv = process.env,
): PanelPathRoute[] =>
	[
		{
			name: "convex",
			prefix: "/convex",
			url: env.PANARA_CLOUD_CONVEX_UPSTREAM,
			stripPrefix: true,
			inert: true,
		},
		// Convex's Node action runtime calls back to
		// `new URL("/api/actions/...", CONVEX_CLOUD_ORIGIN)`, which drops the
		// `/convex` prefix; without this route those callbacks reach the web
		// app and every "use node" action that runs a query or mutation fails.
		{
			name: "convex-actions",
			prefix: "/api/actions",
			url: env.PANARA_CLOUD_CONVEX_UPSTREAM,
			stripPrefix: false,
			inert: true,
		},
		{
			name: "convex-site",
			prefix: "/convex-site",
			url: env.PANARA_CLOUD_CONVEX_SITE_UPSTREAM,
			stripPrefix: true,
		},
		{
			name: "live",
			prefix: "/live",
			url: env.PANARA_CLOUD_LIVE_UPSTREAM,
			stripPrefix: false,
		},
	].flatMap((route) =>
		route.url?.trim() ? [{ ...route, url: route.url.trim() }] : [],
	);

// The dashboard and API are served on their own entry point, by a router
// that asks for a password (dashboardRoutingConfig). Traefik's "insecure"
// API would answer every container on the Panara Cloud network without one,
// so it is never switched on. The name matters: routers that name no entry
// point attach to every entry point except the one called "traefik", so no
// other router can answer on this port by default.
export const DASHBOARD_ENTRY_POINT = "traefik";
const DASHBOARD_ADDRESS = `:${TRAEFIK_DASHBOARD_PORT}`;
// The leading "__" can't clash with an appName (those start with a letter or
// digit) or with a certificate's config ("_" and then a letter or digit).
export const DASHBOARD_CONFIG_FILE = "__dashboard.yml";
export const DASHBOARD_CONFIG_PATH = `${paths.traefikDynamic}/${DASHBOARD_CONFIG_FILE}`;

// What the dashboard should be on a host:
//   a list  on, signing in the given htpasswd users ("name:hash")
//   null    off
//   "keep"  as it is on the host when it is behind a password, else off
//           (the installer's panel-setup, which has no password to give)
export type DashboardSetting = string[] | "keep" | null;

// Every path on the port asks for the password, not only the dashboard's
// and the API's, so nothing on it answers without one.
const DASHBOARD_MIDDLEWARE = "panara-cloud-dashboard-auth";
export const dashboardRoutingConfig = (users: string[]): FileConfig => ({
	http: {
		routers: {
			"panara-cloud-dashboard": {
				rule: "PathPrefix(`/`)",
				service: "api@internal",
				entryPoints: [DASHBOARD_ENTRY_POINT],
				middlewares: [DASHBOARD_MIDDLEWARE],
			},
		},
		middlewares: {
			[DASHBOARD_MIDDLEWARE]: { basicAuth: { users } },
		},
	},
});

// Traefik wants an account address before it requests a certificate; the
// panel's own address replaces this one (updateLetsEncryptEmail).
const PLACEHOLDER_ACME_EMAIL = "test@localhost.com";

const WATCHED = { exposedByDefault: false, watch: true };

// Swarm workers can't use the swarm provider, so it's left out there.
export const mainTraefikConfig = (
	withSwarmProvider: boolean,
	dashboard = false,
): MainTraefikConfig => {
	const providers: Record<string, unknown> = {};
	if (withSwarmProvider) providers.swarm = { ...WATCHED };
	providers.docker = { ...WATCHED, network: NETWORK_NAME };
	providers.file = { directory: CONTAINER_DYNAMIC_PATH, watch: true };
	const entryPoints: Record<string, unknown> = {
		web: { address: `:${TRAEFIK_PORT}` },
		websecure: {
			address: `:${TRAEFIK_SSL_PORT}`,
			http3: { advertisedPort: TRAEFIK_HTTP3_PORT },
			http: { tls: { certResolver: "letsencrypt" } },
		},
	};
	const config: MainTraefikConfig = { providers, entryPoints };
	if (dashboard) {
		entryPoints[DASHBOARD_ENTRY_POINT] = { address: DASHBOARD_ADDRESS };
		config.api = { dashboard: true };
	}
	const acme = {
		email: PLACEHOLDER_ACME_EMAIL,
		storage: ACME_PATH,
		httpChallenge: { entryPoint: "web" },
	};
	config.certificatesResolvers = { letsencrypt: { acme } };
	applyInternalHeaderStrip(config);
	return config;
};

const httpMiddlewares = (middlewares: Record<string, HttpMiddleware>) => ({
	http: { middlewares },
});

export const internalHeadersConfig = (): FileConfig =>
	httpMiddlewares({
		[STRIP_INTERNAL_MIDDLEWARE]: {
			headers: {
				customRequestHeaders: Object.fromEntries(
					INTERNAL_HEADERS.map((name) => [name, ""]),
				),
			},
		},
	});

export const viaConfig = (secret: string): FileConfig =>
	httpMiddlewares({
		[VIA_MIDDLEWARE]: {
			headers: { customRequestHeaders: { "X-Panara-Via": secret } },
		},
	});

export const defaultMiddlewares = (): FileConfig =>
	httpMiddlewares({
		"redirect-to-https": {
			redirectScheme: { scheme: "https", permanent: true },
		},
	});

export const toYaml = (value: unknown): string =>
	stringify(value, { lineWidth: 0 });

export const readYaml = async <T>(
	host: Host,
	path: string,
): Promise<T | null> => {
	const content = await host.readFile(path);
	if (content === null || !content.trim()) return null;
	return (parseYaml(content, { merge: false }) as T) ?? null;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// A UDP entry point has no HTTP routers to give a middleware to.
const isUdpEntryPoint = (entryPoint: Record<string, unknown>) =>
	typeof entryPoint.address === "string" &&
	/\/udp\s*$/i.test(entryPoint.address);

// Makes every entry point remove the internal headers first. An entry point
// someone added by hand gets it too, and keeps its own middlewares after it.
export const applyInternalHeaderStrip = (
	config: MainTraefikConfig,
): boolean => {
	let changed = false;
	for (const entryPoint of Object.values(config.entryPoints ?? {})) {
		if (!isObject(entryPoint) || isUdpEntryPoint(entryPoint)) continue;
		const http = isObject(entryPoint.http) ? entryPoint.http : {};
		const middlewares = Array.isArray(http.middlewares)
			? (http.middlewares as unknown[])
			: [];
		if (middlewares[0] === STRIP_INTERNAL_REF) continue;
		entryPoint.http = {
			...http,
			middlewares: [
				STRIP_INTERNAL_REF,
				...middlewares.filter((name) => name !== STRIP_INTERNAL_REF),
			],
		};
		changed = true;
	}
	return changed;
};

export const ensureInternalHeadersFile = async (host: Host) => {
	const content = toYaml(internalHeadersConfig());
	if ((await host.readFile(INTERNAL_HEADERS_PATH)) !== content) {
		await host.writeFile(INTERNAL_HEADERS_PATH, content);
	}
};

// For a host whose Traefik is not restarted now: the main config names the
// strip from the next start on. Returns whether it changed.
export const ensureInternalHeaderStrip = async (
	host: Host,
): Promise<boolean> => {
	await ensureInternalHeadersFile(host);
	const existing = await host.readFile(MAIN_CONFIG_PATH);
	if (existing === null) return false;
	const config = parseYaml(existing, {
		merge: false,
	}) as MainTraefikConfig | null;
	if (!isObject(config) || !applyInternalHeaderStrip(config)) return false;
	await host.writeFile(`${MAIN_CONFIG_PATH}.bak`, existing);
	await host.writeFile(MAIN_CONFIG_PATH, toYaml(config));
	return true;
};

// What the file browser writes as the main config: with the strip on every
// entry point, as the panel writes it. Anything that isn't a YAML mapping is
// written as it is, and Traefik reports it.
export const withInternalHeaderStrip = (content: string): string => {
	try {
		const config = parseYaml(content, { merge: false });
		if (!isObject(config) || !applyInternalHeaderStrip(config)) {
			return content;
		}
		return toYaml(config);
	} catch {
		return content;
	}
};

const dashboardEntryPoint = (config: MainTraefikConfig | null) =>
	config?.entryPoints?.[DASHBOARD_ENTRY_POINT];

// Whether the host serves the dashboard, and only behind a password.
export const dashboardProtected = async (host: Host): Promise<boolean> => {
	try {
		const main = await readYaml<MainTraefikConfig>(host, MAIN_CONFIG_PATH);
		if (!main || main.api?.insecure === true || !dashboardEntryPoint(main)) {
			return false;
		}
		const routing = await readYaml<FileConfig>(host, DASHBOARD_CONFIG_PATH);
		const auth: unknown = routing?.http?.middlewares?.[DASHBOARD_MIDDLEWARE];
		const users =
			isObject(auth) && isObject(auth.basicAuth) && auth.basicAuth.users;
		return Array.isArray(users) && users.length > 0;
	} catch {
		return false;
	}
};

// Whether the host's Traefik still has an API that answers without a
// password: the unauthenticated one 0.2.0 and earlier wrote for a dashboard
// that was on, or the `api` block they wrote with the dashboard off, which
// keeps api@internal for any router that names it. The only `api` block an
// apply leaves is the one of a dashboard behind its password, so a host
// that was applied is never reported again.
export const insecureApiApplied = async (host: Host): Promise<boolean> => {
	try {
		const main = await readYaml<MainTraefikConfig>(host, MAIN_CONFIG_PATH);
		if (!main || main.api === undefined) return false;
		return main.api?.insecure === true || !(await dashboardProtected(host));
	} catch {
		return false;
	}
};

// Makes the main config serve the dashboard's entry point or not, and never
// the insecure API. When the dashboard is off the API is not enabled at
// all: with an `api` block Traefik has the service api@internal, which
// answers without a password on any router that names it. An entry point
// called "traefik" on another address is someone's own and stays.
const applyDashboard = (config: MainTraefikConfig, on: boolean): boolean => {
	let changed = false;
	if (!on && config.api !== undefined) {
		delete config.api;
		changed = true;
	}
	if (on && config.api?.insecure !== undefined) {
		const { insecure: _insecure, ...api } = config.api;
		config.api = { dashboard: true, ...api };
		changed = true;
	}
	if (on && !config.api) {
		config.api = { dashboard: true };
		changed = true;
	}
	const current = dashboardEntryPoint(config);
	const ours = isObject(current) && current.address === DASHBOARD_ADDRESS;
	if (on && !ours) {
		config.entryPoints = {
			...config.entryPoints,
			[DASHBOARD_ENTRY_POINT]: { address: DASHBOARD_ADDRESS },
		};
		changed = true;
	}
	if (!on && ours) {
		const { [DASHBOARD_ENTRY_POINT]: _dashboard, ...entryPoints } =
			config.entryPoints ?? {};
		config.entryPoints = entryPoints;
		changed = true;
	}
	return changed;
};

// Writes the main config and default middlewares when missing; on a Swarm
// worker it also strips the swarm provider from an existing config. The
// dashboard's entry point and its password-protected router follow
// `dashboard`; an existing config loses the insecure API whatever it says.
export const ensureTraefikConfig = async (
	host: Host,
	options: { swarmWorker: boolean; dashboard: DashboardSetting },
): Promise<{
	wroteMain: boolean;
	changedMain: boolean;
	wroteMiddlewares: boolean;
	dashboard: boolean;
}> => {
	const users =
		options.dashboard === "keep"
			? (await dashboardProtected(host))
				? "keep"
				: null
			: options.dashboard && options.dashboard.length > 0
				? options.dashboard
				: null;
	const dashboard = users !== null;
	let wroteMain = false;
	let changedMain = false;
	await ensureInternalHeadersFile(host);
	const existing = await host.readFile(MAIN_CONFIG_PATH);
	if (existing === null) {
		await host.writeFile(
			MAIN_CONFIG_PATH,
			toYaml(mainTraefikConfig(!options.swarmWorker, dashboard)),
		);
		wroteMain = true;
	} else {
		const config = parseYaml(existing, {
			merge: false,
		}) as MainTraefikConfig | null;
		if (
			options.swarmWorker &&
			config?.providers &&
			"swarm" in config.providers
		) {
			delete config.providers.swarm;
			changedMain = true;
		}
		if (config && applyDashboard(config, dashboard)) changedMain = true;
		if (config && applyInternalHeaderStrip(config)) changedMain = true;
		if (changedMain) {
			await host.writeFile(`${MAIN_CONFIG_PATH}.bak`, existing);
			await host.writeFile(MAIN_CONFIG_PATH, toYaml(config));
		}
	}
	if (users === null) {
		await removeHostPath(host, DASHBOARD_CONFIG_PATH);
	} else if (users !== "keep") {
		const routing = toYaml(dashboardRoutingConfig(users));
		if ((await host.readFile(DASHBOARD_CONFIG_PATH)) !== routing) {
			await host.writeFile(DASHBOARD_CONFIG_PATH, routing, 0o600);
		}
	}
	let wroteMiddlewares = false;
	if ((await host.readFile(MIDDLEWARES_PATH)) === null) {
		await host.writeFile(MIDDLEWARES_PATH, toYaml(defaultMiddlewares()));
		wroteMiddlewares = true;
	}
	await host.exec(
		`f=${ACME_PATH}; [ -f "$f" ] && { chmod 600 "$f" 2>/dev/null || sudo -n chmod 600 "$f"; } || true`,
	);
	return { wroteMain, changedMain, wroteMiddlewares, dashboard };
};

export const updateLetsEncryptEmail = async (
	host: Host,
	email: string,
): Promise<boolean> => {
	const config = await readYaml<MainTraefikConfig>(host, MAIN_CONFIG_PATH);
	const acme = config?.certificatesResolvers?.letsencrypt?.acme;
	if (!config || !acme) {
		throw new Error("Invalid Let's Encrypt configuration structure.");
	}
	if (acme.email === email) return false;
	acme.email = email;
	await host.writeFile(MAIN_CONFIG_PATH, toYaml(config));
	return true;
};

// The email Traefik's Let's Encrypt account is registered with, null while
// it has none (it registers when it first requests a certificate).
export const acmeAccountEmail = async (host: Host): Promise<string | null> => {
	const content = await host.readFile(ACME_PATH);
	if (!content?.trim()) return null;
	try {
		const stored = JSON.parse(content) as {
			letsencrypt?: { Account?: { Email?: string } | null };
		};
		return stored.letsencrypt?.Account?.Email?.trim() || null;
	} catch {
		return null;
	}
};

export type PanelRouting = {
	host: string | null;
	https: boolean;
	certificateType: CertificateType;
};

// Traefik routing config for the panel itself.
export const panelRoutingConfig = (
	panel: PanelRouting,
	pathRoutes: PanelPathRoute[] = panelPathRoutes(),
	via = false,
): FileConfig | null => {
	if (!panel.host) return null;
	const hostRule = `Host(\`${new URL(`http://${panel.host}`).hostname}\`)`;
	const routers: Record<string, HttpRouter> = {};
	const services: Record<string, HttpService> = {};
	const middlewares: Record<string, HttpMiddleware> = {};
	const addRouters = (
		name: string,
		rule: string,
		service: string,
		extraMiddlewares: string[],
	) => {
		routers[`panara-cloud-router-${name}`] = {
			rule,
			service,
			entryPoints: ["web"],
			middlewares: [
				...(panel.https ? ["redirect-to-https"] : []),
				...(panel.https ? [] : extraMiddlewares),
			],
		};
		if (panel.https) {
			routers[`panara-cloud-router-${name}-secure`] = {
				rule,
				service,
				entryPoints: ["websecure"],
				...(extraMiddlewares.length > 0 && { middlewares: extraMiddlewares }),
				...(panel.certificateType === "letsencrypt" && {
					tls: { certResolver: "letsencrypt" },
				}),
			};
		}
	};
	const appService = "panara-cloud-service-app";
	services[appService] = {
		loadBalancer: {
			servers: [{ url: PANEL_SERVICE_URL }],
			passHostHeader: true,
		},
	};
	addRouters("app", hostRule, appService, via ? [VIA_MIDDLEWARE] : []);
	for (const route of pathRoutes) {
		const service = `panara-cloud-service-${route.name}`;
		services[service] = {
			loadBalancer: { servers: [{ url: route.url }], passHostHeader: true },
		};
		const strip = `panara-cloud-strip-${route.name}`;
		if (route.stripPrefix) {
			middlewares[strip] = { stripPrefix: { prefixes: [route.prefix] } };
		}
		if (route.inert) {
			middlewares[INERT_MIDDLEWARE] = {
				headers: { customResponseHeaders: INERT_RESPONSE_HEADERS },
			};
		}
		addRouters(
			route.name,
			`${hostRule} && PathPrefix(\`${route.prefix}\`)`,
			service,
			[
				...(route.stripPrefix ? [strip] : []),
				...(route.inert ? [INERT_MIDDLEWARE] : []),
			],
		);
	}
	return {
		http: {
			routers,
			services,
			...(Object.keys(middlewares).length > 0 && { middlewares }),
		},
	};
};

// What the installer's `panel-setup` does with the panel's routing. With a
// domain it routes that domain. With none, the routing is left as it is:
// Settings → Domain may have routed one the installer knows nothing of, and
// an upgrade must not take it away. Only a run that removes the installer's
// own domain (PANARA_CLOUD_DOMAIN_REMOVED) clears it.
export const installerPanelRouting = (
	env: NodeJS.ProcessEnv,
): PanelRouting | "keep" => {
	const host = env.PANARA_CLOUD_DOMAIN?.trim() || null;
	if (!host && env.PANARA_CLOUD_DOMAIN_REMOVED !== "true") return "keep";
	const https = host !== null && env.PANARA_CLOUD_HTTPS === "true";
	return { host, https, certificateType: https ? "letsencrypt" : "none" };
};

// The routing the panel's config on the host was written for, null without
// one. "custom" certificates read as "none": the two are written alike.
export const writtenPanelRouting = async (
	host: Host,
): Promise<PanelRouting | null> => {
	const routers =
		(await readYaml<FileConfig>(host, PANEL_CONFIG_PATH))?.http?.routers ?? {};
	const name =
		routers["panara-cloud-router-app"]?.rule?.match(/^Host\(`([^`]+)`\)$/)?.[1];
	if (!name) return null;
	const secure = routers["panara-cloud-router-app-secure"];
	return {
		host: name,
		https: secure !== undefined,
		certificateType:
			secure?.tls?.certResolver === "letsencrypt" ? "letsencrypt" : "none",
	};
};

export const readViaSecret = async (host: Host): Promise<string | null> => {
	const secret = (await host.readFile(VIA_SECRET_PATH))?.trim() ?? "";
	return VIA_SECRET_PATTERN.test(secret) ? secret : null;
};

// The via middleware's file is there before a router names it and stays
// until none does: a router naming a middleware that doesn't exist fails.
// Without a via secret the panel is still routed, and its web server takes
// every request for one from Traefik's own address.
export const writePanelRouting = async (host: Host, panel: PanelRouting) => {
	const via = panel.host ? await readViaSecret(host) : null;
	const config = panelRoutingConfig(panel, panelPathRoutes(), via !== null);
	if (via) {
		const content = toYaml(viaConfig(via));
		if ((await host.readFile(VIA_CONFIG_PATH)) !== content) {
			await host.writeFile(VIA_CONFIG_PATH, content, 0o600);
		}
	}
	if (config) {
		await host.writeFile(PANEL_CONFIG_PATH, toYaml(config));
	} else {
		await removeHostPath(host, PANEL_CONFIG_PATH);
	}
	if (!via) await removeHostPath(host, VIA_CONFIG_PATH);
	return { via: via !== null };
};
