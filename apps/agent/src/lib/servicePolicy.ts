import { logDriverTrustProblems } from "@panara-cloud/backend/dockerSwarm";
import type Dockerode from "dockerode";
import { NETWORK_NAME, RESERVED_PORTS } from "./constants";

const ADMIN_ONLY =
	"is only available to the instance administrator on the panel's organization";

// Swarm settings of application and database services that reach the host
// or the panel's routing are honoured only for trusted (instance admin)
// jobs, whatever the backend let through.
export const swarmSpecProblems = (
	spec: Dockerode.CreateServiceOptions,
): string[] => {
	const problems: string[] = [];
	const task = spec.TaskTemplate as
		| {
				ContainerSpec?: { Labels?: Record<string, string> };
				Networks?: { Target?: string; Aliases?: string[] }[];
				LogDriver?: { Name?: string; Options?: Record<string, string> };
		  }
		| undefined;
	for (const [key, value] of Object.entries(
		task?.ContainerSpec?.Labels ?? {},
	)) {
		// The one every service carries (HIDDEN_FROM_TRAEFIK).
		if (key === "traefik.enable" && value === "false") continue;
		if (/^\s*(traefik|com\.docker)\./i.test(key)) {
			problems.push(`label ${key}`);
		}
	}
	for (const network of task?.Networks ?? []) {
		const target = String(network.Target ?? "").trim();
		if (
			/^(host|bridge|none)$/i.test(target) ||
			(/^panara[-_.]?cloud/i.test(target) && target !== NETWORK_NAME)
		) {
			problems.push(`network ${target}`);
		}
		// An alias is a DNS name on the shared network, where the panel's own
		// services are reached by theirs.
		for (const alias of network.Aliases ?? []) {
			if (/^panara[-_.]?cloud/i.test(String(alias).trim())) {
				problems.push(`network alias ${String(alias).trim()}`);
			}
		}
	}
	for (const port of spec.EndpointSpec?.Ports ?? []) {
		if (port.PublishedPort && RESERVED_PORTS.has(port.PublishedPort)) {
			problems.push(`published port ${port.PublishedPort}`);
		}
	}
	const driver = task?.LogDriver;
	problems.push(
		...logDriverTrustProblems(
			driver
				? {
						Name: driver.Name,
						Options: Object.entries(driver.Options ?? {}).map(
							([key, value]) => ({ key, value }),
						),
					}
				: undefined,
		),
	);
	return problems;
};

export const assertSwarmSpecAllowed = (
	spec: Dockerode.CreateServiceOptions,
	trusted: boolean,
) => {
	if (trusted) return;
	const problems = swarmSpecProblems(spec);
	if (problems.length) {
		throw new Error(
			`These service settings reach the host or the panel's routing and ${ADMIN_ONLY}: ${problems.join(", ")}`,
		);
	}
};
