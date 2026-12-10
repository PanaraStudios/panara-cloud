import type Dockerode from "dockerode";
import type { Host } from "../../host/types";
import { NETWORK_NAME, paths, TRAEFIK_CONTAINER } from "../../lib/constants";
import { pinnedImage } from "../../lib/pinnedImage";
import {
	acmeAccountEmail,
	CONTAINER_DYNAMIC_PATH,
	insecureApiApplied,
	MAIN_CONFIG_PATH,
	TRAEFIK_DASHBOARD_PORT,
	TRAEFIK_HTTP3_PORT,
	TRAEFIK_IMAGE,
	TRAEFIK_PORT,
	TRAEFIK_SSL_PORT,
	TRAEFIK_VERSION,
	updateLetsEncryptEmail,
} from "./config";

const NEXT_CONTAINER = `${TRAEFIK_CONTAINER}-next`;
const PREVIOUS_CONTAINER = `${TRAEFIK_CONTAINER}-previous`;

export type TraefikPort = {
	targetPort: number;
	publishedPort: number;
	protocol: "tcp" | "udp" | "sctp";
};

export type TraefikOptions = {
	// null keeps the running container's environment.
	env: string[] | null;
	additionalPorts: TraefikPort[];
	dashboard: boolean;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const inspect = (docker: Dockerode, name: string) =>
	docker
		.getContainer(name)
		.inspect()
		.catch(() => null);

const BASE_PORT_KEYS = new Set([
	`${TRAEFIK_PORT}/tcp`,
	`${TRAEFIK_SSL_PORT}/tcp`,
	`${TRAEFIK_HTTP3_PORT}/udp`,
]);

export type TraefikState = {
	exists: boolean;
	state: string | null;
	image: string | null;
	version: string | null;
	recommendedVersion: string;
	versionStatus: "current" | "outdated" | "newer" | "unknown" | "custom";
	env: string[];
	additionalPorts: TraefikPort[];
	dashboard: boolean;
	// The configuration still has an API that answers without a password
	// (insecureApiApplied): the backend queues a Traefik apply when it reads
	// this.
	insecureApi: boolean;
};

const compareVersions = (a: string, b: string): number => {
	const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
	const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (diff !== 0) return Math.sign(diff);
	}
	return 0;
};

const OFFICIAL_TRAEFIK_REPOSITORIES = new Set([
	"traefik",
	"library/traefik",
	"docker.io/traefik",
	"docker.io/library/traefik",
]);

// Custom-image check: anything but the official image (any tag)
// is left alone by updates.
export const isOfficialTraefikImage = (image: string) => {
	const withoutDigest = image.split("@")[0] ?? "";
	const slash = withoutDigest.lastIndexOf("/");
	const colon = withoutDigest.lastIndexOf(":");
	const repository =
		colon > slash ? withoutDigest.slice(0, colon) : withoutDigest;
	return OFFICIAL_TRAEFIK_REPOSITORIES.has(repository.toLowerCase());
};

// Env the image itself sets; re-passing it would pin stale values.
const isImageEnv = (entry: string) => entry.startsWith("PATH=");

export const readTraefikState = async (host: Host): Promise<TraefikState> => {
	const info = await inspect(host.docker(), TRAEFIK_CONTAINER);
	const insecureApi = await insecureApiApplied(host);
	if (!info) {
		return {
			exists: false,
			state: null,
			image: null,
			version: null,
			recommendedVersion: TRAEFIK_VERSION,
			versionStatus: "unknown",
			env: [],
			additionalPorts: [],
			dashboard: false,
			insecureApi,
		};
	}
	const image = info.Config.Image;
	const version =
		image.replace(/@.*/, "").split(":").at(-1)?.replace(/^v/, "") ?? null;
	const bindings = info.HostConfig.PortBindings ?? {};
	const additionalPorts: TraefikPort[] = [];
	let dashboard = false;
	for (const [key, binds] of Object.entries(bindings)) {
		const [target, protocol = "tcp"] = key.split("/");
		const published = Number(
			(binds as { HostPort?: string }[] | null)?.[0]?.HostPort,
		);
		if (BASE_PORT_KEYS.has(key) || !published) continue;
		if (Number(target) === TRAEFIK_DASHBOARD_PORT && protocol === "tcp") {
			dashboard = true;
			continue;
		}
		additionalPorts.push({
			targetPort: Number(target),
			publishedPort: published,
			protocol: protocol as TraefikPort["protocol"],
		});
	}
	const cmp =
		version && /^\d/.test(version)
			? compareVersions(version, TRAEFIK_VERSION)
			: null;
	const custom = !isOfficialTraefikImage(image);
	return {
		exists: true,
		state: info.State.Status,
		image,
		version,
		recommendedVersion: TRAEFIK_VERSION,
		versionStatus: custom
			? "custom"
			: cmp === null
				? "unknown"
				: cmp < 0
					? "outdated"
					: cmp > 0
						? "newer"
						: "current",
		env: (info.Config.Env ?? []).filter((entry) => !isImageEnv(entry)),
		additionalPorts,
		dashboard,
		insecureApi,
	};
};

export const ensureTraefikImage = (host: Host): Promise<string> =>
	pinnedImage(host.docker(), TRAEFIK_IMAGE);

// Puts a moved-aside Traefik back under its own name and starts it, even
// when the rename fails, so the server is never left without one running.
const reinstate = async (
	docker: Dockerode,
	previous: Dockerode.ContainerInspectInfo,
) => {
	const container = docker.getContainer(previous.Id);
	if (previous.State.Running) await container.stop().catch(() => {});
	await container
		.rename({ name: TRAEFIK_CONTAINER })
		.finally(() => container.start().catch(() => {}));
};

// A recreate cut off half way (the agent stopped between its renames)
// leaves a `-next` and/or a `-previous` container. This settles on one
// Traefik: the current one if it ever ran, otherwise the previous one.
export const restoreInterruptedTraefik = async (host: Host): Promise<void> => {
	const docker = host.docker();
	const next = await inspect(docker, NEXT_CONTAINER);
	const previous = await inspect(docker, PREVIOUS_CONTAINER);
	if (!next && !previous) return;
	const current = await inspect(docker, TRAEFIK_CONTAINER);
	const neverStarted = current?.State.Status === "created";
	if (current && !(neverStarted && previous)) {
		// The replacement was in place; it only needs starting.
		if (next && !current.State.Running) {
			await docker.getContainer(current.Id).start();
		}
	} else {
		if (current) await docker.getContainer(current.Id).remove({ force: true });
		if (previous) await reinstate(docker, previous);
	}
	if (next) await docker.getContainer(next.Id).remove({ force: true });
};

const assertPortsFree = async (docker: Dockerode, ports: number[]) => {
	const containers = await docker.listContainers();
	for (const container of containers) {
		const name = container.Names[0]?.replace(/^\//, "") ?? container.Id;
		if (name.startsWith(TRAEFIK_CONTAINER)) continue;
		for (const port of container.Ports ?? []) {
			if (port.PublicPort && ports.includes(port.PublicPort)) {
				throw new Error(`Port ${port.PublicPort} is already in use by ${name}`);
			}
		}
	}
};

// With `restart: always` a container that dies at start is just started
// again, so being up proves nothing. It must still be on the same start
// two seconds later.
const confirmStaysUp = async (container: Dockerode.Container) => {
	await sleep(3000);
	const { State: before } = await container.inspect();
	await sleep(2000);
	const { State: after } = await container.inspect();
	if (after.Running && after.StartedAt === before.StartedAt) return;
	const logs = (await container
		.logs({ stdout: true, stderr: true, tail: 5 })
		.catch(() => null)) as Buffer | null;
	const reason = logs ? lastLogLine(logs) : "";
	throw new Error(
		`The new Traefik container stopped right after starting${reason && `: ${reason}`}`,
	);
};

// Docker sends the logs of a container without a TTY as frames: an 8-byte
// header whose last four bytes give the payload's length, then the payload.
function* logPayloads(logs: Buffer) {
	let at = 0;
	while (at + 8 <= logs.length) {
		const length = logs.readUInt32BE(at + 4);
		yield logs.subarray(at + 8, at + 8 + length).toString();
		at += 8 + length;
	}
}

// Built from a string: a control character in a regex literal trips the linter.
const COLOUR_CODES = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export const lastLogLine = (logs: Buffer): string => {
	const text = [...logPayloads(logs)].join("").replace(COLOUR_CODES, "");
	const last = text.trim().split("\n").at(-1) ?? "";
	return last.trim().slice(0, 300);
};

type Published = [
	target: number,
	published: number,
	protocol: string,
	hostIp?: string,
];

export const containerSettings = (
	env: string[],
	options: TraefikOptions,
	image: string,
): Dockerode.ContainerCreateOptions => {
	const ports: Published[] = [
		[TRAEFIK_PORT, TRAEFIK_PORT, "tcp"],
		[TRAEFIK_SSL_PORT, TRAEFIK_SSL_PORT, "tcp"],
		[TRAEFIK_HTTP3_PORT, TRAEFIK_HTTP3_PORT, "udp"],
		// The dashboard is for an SSH tunnel, never the internet.
		...(options.dashboard
			? [
					[
						TRAEFIK_DASHBOARD_PORT,
						TRAEFIK_DASHBOARD_PORT,
						"tcp",
						"127.0.0.1",
					] satisfies Published,
				]
			: []),
		...options.additionalPorts.map(
			(port): Published => [port.targetPort, port.publishedPort, port.protocol],
		),
	];
	const key = ([target, , protocol]: Published) => `${target}/${protocol}`;
	return {
		name: NEXT_CONTAINER,
		Image: image,
		Env: env,
		Labels: { "panara-cloud.managed": "true" },
		ExposedPorts: Object.fromEntries(ports.map((port) => [key(port), {}])),
		NetworkingConfig: { EndpointsConfig: { [NETWORK_NAME]: {} } },
		HostConfig: {
			RestartPolicy: { Name: "always" },
			Binds: [
				`${MAIN_CONFIG_PATH}:/etc/traefik/traefik.yml`,
				`${paths.traefikDynamic}:${CONTAINER_DYNAMIC_PATH}`,
				"/var/run/docker.sock:/var/run/docker.sock",
			],
			PortBindings: Object.fromEntries(
				ports.map((port) => {
					const [, published, , hostIp] = port;
					const binding = {
						HostPort: String(published),
						...(hostIp && { HostIp: hostIp }),
					};
					return [key(port), [binding]];
				}),
			),
		},
	};
};

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : error;

// The old Traefik goes back under its name, running if it was. Returns the
// error to report for the failed recreate.
const putBack = async (
	old: Dockerode.Container,
	wasRunning: boolean,
	failure: unknown,
) => {
	const reason = String(messageOf(failure));
	try {
		await old.rename({ name: TRAEFIK_CONTAINER });
		if (wasRunning) await old.start();
	} catch (restoreError) {
		return new Error(
			`${reason}. Restoring the previous Traefik also failed: ${messageOf(restoreError)}`,
		);
	}
	return new Error(`${reason}. The previous Traefik was restored.`);
};

// Replaces the standalone Traefik container without a window where a broken
// one is left: the new container is created first, the old one only renamed
// aside, and the old one comes back if the new one doesn't stay up (bad
// config, port clash).
export const recreateTraefik = async (
	host: Host,
	options: TraefikOptions,
	log: (line: string) => void = () => {},
): Promise<void> => {
	const docker = host.docker();
	await restoreInterruptedTraefik(host);
	log(`Ensuring image ${TRAEFIK_IMAGE}`);
	const image = await ensureTraefikImage(host);
	const oldInfo = await inspect(docker, TRAEFIK_CONTAINER);
	const old = oldInfo && docker.getContainer(oldInfo.Id);
	const wasRunning = oldInfo?.State.Running ?? false;
	const env =
		options.env ?? (oldInfo?.Config.Env ?? []).filter((e) => !isImageEnv(e));
	const hostPorts = [
		...(options.dashboard ? [TRAEFIK_DASHBOARD_PORT] : []),
		...options.additionalPorts.map((port) => port.publishedPort),
	];
	if (hostPorts.length > 0) await assertPortsFree(docker, hostPorts);
	// Networks someone attached the old container to by hand.
	const extraNetworks = Object.entries(
		oldInfo?.NetworkSettings?.Networks ?? {},
	).filter(([network]) => network !== NETWORK_NAME);
	const discard = (container?: Dockerode.Container) =>
		container?.remove({ force: true }).catch(() => {});

	let created: Dockerode.Container | undefined;
	let oldAside = false;
	try {
		await discard(docker.getContainer(NEXT_CONTAINER));
		created = await docker.createContainer(
			containerSettings(env, options, image),
		);
		for (const [, endpoint] of extraNetworks) {
			await docker.getNetwork(endpoint.NetworkID).connect({
				Container: created.id,
				EndpointConfig: { Aliases: endpoint.Aliases ?? undefined },
			});
		}
		if (old) {
			await discard(docker.getContainer(PREVIOUS_CONTAINER));
			log("Stopping the current Traefik");
			await old.stop().catch(() => {});
			await old.rename({ name: PREVIOUS_CONTAINER });
			oldAside = true;
			// Lets the old container release its ports.
			await sleep(2000);
		}
		await created.rename({ name: TRAEFIK_CONTAINER });
		log("Starting Traefik");
		await created.start();
		await confirmStaysUp(created);
	} catch (error) {
		if (old && !oldAside) {
			// Stopped, but still under its own name: it only needs starting.
			const now = await old.inspect().catch(() => null);
			if (wasRunning && !now?.State.Running) await old.start();
		}
		await discard(created);
		throw old && oldAside ? await putBack(old, wasRunning, error) : error;
	}
	await discard(old ?? undefined);
	log(`Traefik ${TRAEFIK_VERSION} is running ✅`);
};

// Creates Traefik only when it doesn't exist (server setup).
export const ensureTraefik = async (
	host: Host,
	options: TraefikOptions,
	log: (line: string) => void = () => {},
): Promise<"created" | "exists"> => {
	await restoreInterruptedTraefik(host);
	if (await inspect(host.docker(), TRAEFIK_CONTAINER)) {
		log("Traefik already exists ✅");
		return "exists";
	}
	await recreateTraefik(host, options, log);
	return "created";
};

export const restartTraefik = async (host: Host): Promise<void> => {
	await host.docker().getContainer(TRAEFIK_CONTAINER).restart();
};

// Saves the Let's Encrypt email, and restarts Traefik only when that does
// something. The email is in Traefik's static configuration, read at start,
// and Traefik uses it for one thing: registering its account, the first time
// it requests a certificate (pkg/provider/acme/provider.go, initAccount, in
// Traefik 3.7). Once acme.json holds an account, Traefik keeps it whatever
// the configuration says, so a restart would stop every application for a
// few seconds and change nothing. Before the first registration the restart
// is what makes Traefik register with this address; call this before the
// panel's route is written, since the route is what triggers the request.
export const applyLetsEncryptEmail = async (
	host: Host,
	email: string,
	log: (line: string) => void,
	traefik: {
		exists: () => Promise<boolean>;
		restart: () => Promise<void>;
	} = {
		exists: async () => (await readTraefikState(host)).exists,
		restart: () => restartTraefik(host),
	},
): Promise<"unchanged" | "saved" | "restarted"> => {
	if (!(await updateLetsEncryptEmail(host, email))) return "unchanged";
	const registered = await acmeAccountEmail(host);
	if (registered) {
		log(
			`Let's Encrypt email saved. Traefik is already registered with Let's Encrypt (as ${registered}) and keeps that account, so it is not restarted`,
		);
		return "saved";
	}
	if (!(await traefik.exists())) return "saved";
	log(
		"Let's Encrypt email saved; restarting Traefik so it registers with it. Applications do not answer for a few seconds",
	);
	await traefik.restart();
	return "restarted";
};
