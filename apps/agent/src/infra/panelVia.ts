import { randomBytes } from "node:crypto";
import type Dockerode from "dockerode";
import type { Host } from "../host/types";
import {
	ensureInternalHeaderStrip,
	readViaSecret,
	VIA_SECRET_PATH,
	writePanelRouting,
	writtenPanelRouting,
} from "./traefik/config";

export const VIA_SECRET_ENV = "PANARA_CLOUD_VIA_SECRET";

const statusCode = (error: unknown) =>
	(error as { statusCode?: number }).statusCode;

// Through the Docker API, so the secret is on no command line.
const giveWebServiceVia = async (
	docker: Dockerode,
	name: string,
	secret: string,
): Promise<"updated" | "unchanged" | "missing"> => {
	const service = docker.getService(name);
	let info: Dockerode.Service;
	try {
		info = await service.inspect();
	} catch (error) {
		if (statusCode(error) === 404 || statusCode(error) === 503) {
			return "missing";
		}
		throw error;
	}
	const spec = info.Spec as Dockerode.ServiceSpec;
	const task = spec.TaskTemplate as
		| { ContainerSpec?: { Env?: string[] } }
		| undefined;
	const env = task?.ContainerSpec?.Env ?? [];
	const wanted = `${VIA_SECRET_ENV}=${secret}`;
	if (env.includes(wanted)) return "unchanged";
	await service.update({
		...spec,
		version: Number.parseInt(String(info.Version?.Index), 10),
		TaskTemplate: {
			...task,
			ContainerSpec: {
				...task?.ContainerSpec,
				Env: [
					...env.filter((line) => !line.startsWith(`${VIA_SECRET_ENV}=`)),
					wanted,
				],
			},
		},
	});
	return "updated";
};

// An install updated with the panel's Update ran no installer, and that
// Update was carried out by the agent of the version being left. So this
// agent gives the panel host what the installer's upgrade does: the via
// secret, the web service's copy of it and the panel's routing that sends
// it. Traefik's main config is only written: it reads it when it next
// starts, which this does not force.
export const ensurePanelVia = async (
	host: Host,
	webService: string | null,
	log: (line: string) => void,
) => {
	let secret = await readViaSecret(host);
	if (!secret) {
		secret = randomBytes(32).toString("hex");
		await host.writeFile(VIA_SECRET_PATH, secret, 0o600);
		log(`Via secret created in ${VIA_SECRET_PATH}`);
	}
	if (webService) {
		const web = await giveWebServiceVia(host.docker(), webService, secret);
		if (web === "updated") {
			log(`${webService} restarts once to take the via secret`);
		} else if (web === "missing") {
			log(
				`⚠️ ${webService} is not a Swarm service: set ${VIA_SECRET_ENV} on it to the contents of ${VIA_SECRET_PATH}`,
			);
		}
	}
	if (await ensureInternalHeaderStrip(host)) {
		log(
			"Traefik's main config removes the internal headers on every entry point from its next start on",
		);
	}
	const routing = await writtenPanelRouting(host);
	if (routing) await writePanelRouting(host, routing);
};
