import { readPanelConfig } from "../infra/panel";
import { panelPathRoutes } from "../infra/traefik/config";
import { TRAEFIK_CONTAINER } from "../lib/constants";
import { MONITORING_SERVICE } from "../live/monitoring";
import { CADVISOR_SERVICE_NAME, VECTOR_SERVICE_NAME } from "../platform/vector";

const hostOf = (url: string) => {
	try {
		return new URL(url).hostname;
	} catch {
		return undefined;
	}
};

// The names the panel's own containers answer to on panara-cloud-network:
// Traefik, the monitoring and log collectors, the panel's services as this
// agent was told of them (its images, the Convex backend) and where Traefik
// sends the panel's own routes. All start with panara-cloud on an install
// from the script, and those are refused on every network; a service the
// environment names otherwise is only known from here.
export const panelNetworkNames = (
	env: NodeJS.ProcessEnv = process.env,
): string[] => {
	const names: (string | null | undefined)[] = [
		TRAEFIK_CONTAINER,
		MONITORING_SERVICE,
		VECTOR_SERVICE_NAME,
		CADVISOR_SERVICE_NAME,
		...panelPathRoutes(env).map((route) => hostOf(route.url)),
	];
	try {
		const panel = readPanelConfig(env);
		names.push(
			...panel.services.map((service) => service.name),
			panel.webService,
			panel.agentService,
			panel.convexService,
		);
	} catch {
		// A panel environment the agent cannot read names no service.
	}
	return [...new Set(names.flatMap((name) => (name ? [name] : [])))];
};
