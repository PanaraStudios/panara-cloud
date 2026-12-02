import type Dockerode from "dockerode";
import type { Host } from "../../host/types";
import { NETWORK_NAME, TRAEFIK_CONTAINER } from "../../lib/constants";
import { withDeadline } from "../../lib/deadline";
import { ownImage } from "../../live/terminal";

// At boot Docker starts panara-cloud-traefik (restart: always) as soon as
// dockerd is up, often before Swarm has brought back panara-cloud-network,
// the overlay it is attached to. That start fails once and Docker never
// retries it, so the server comes back without Traefik.
//
// deploy/install.sh carries a byte-identical copy of traefikBootSetup()
// (it runs standalone through `curl | sh`); bootUnit.test.ts checks it.
export const TRAEFIK_BOOT_UNIT = "panara-cloud-traefik.service";
export const TRAEFIK_BOOT_UNIT_PATH = `/etc/systemd/system/${TRAEFIK_BOOT_UNIT}`;

// Waits up to three minutes for the network, then starts Traefik; nothing to
// do when the container doesn't exist. `$$` is systemd's escape for `$`.
// RemainAfterExit with PartOf runs it again when Docker is restarted, which
// has the same race.
export const TRAEFIK_BOOT_UNIT_FILE = `[Unit]
Description=Panara Cloud: start Traefik once the Swarm network is back
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'docker container inspect ${TRAEFIK_CONTAINER} >/dev/null 2>&1 || exit 0; for i in $$(seq 1 90); do if docker network inspect ${NETWORK_NAME} >/dev/null 2>&1 && docker start ${TRAEFIK_CONTAINER} >/dev/null 2>&1; then exit 0; fi; sleep 2; done; echo "${TRAEFIK_CONTAINER} did not start: ${NETWORK_NAME} is missing or the start failed" >&2; exit 1'

[Install]
WantedBy=multi-user.target
`;

// Installs and enables the unit; a second run with the same unit changes
// nothing. Runs as root via $SUDO_CMD (empty in install.sh, which runs as
// root). The unit is not started here: Traefik is running, or not created yet.
// Every step is checked; the block's exit status says whether it worked.
export const traefikBootSetup = () => `
traefik_boot_failed=""
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
	if ! $SUDO_CMD tee ${TRAEFIK_BOOT_UNIT_PATH}.new >/dev/null <<'PANARA_CLOUD_TRAEFIK_BOOT'
${TRAEFIK_BOOT_UNIT_FILE}PANARA_CLOUD_TRAEFIK_BOOT
	then
		traefik_boot_failed="writing ${TRAEFIK_BOOT_UNIT_PATH}"
	elif $SUDO_CMD cmp -s ${TRAEFIK_BOOT_UNIT_PATH}.new ${TRAEFIK_BOOT_UNIT_PATH}; then
		$SUDO_CMD rm -f ${TRAEFIK_BOOT_UNIT_PATH}.new
	elif ! $SUDO_CMD mv ${TRAEFIK_BOOT_UNIT_PATH}.new ${TRAEFIK_BOOT_UNIT_PATH}; then
		traefik_boot_failed="moving it to ${TRAEFIK_BOOT_UNIT_PATH}"
	elif ! $SUDO_CMD systemctl daemon-reload; then
		traefik_boot_failed="systemctl daemon-reload"
	fi
	if [ -z "$traefik_boot_failed" ] && ! $SUDO_CMD systemctl enable ${TRAEFIK_BOOT_UNIT} >/dev/null; then
		traefik_boot_failed="systemctl enable ${TRAEFIK_BOOT_UNIT}"
	fi
	if [ -n "$traefik_boot_failed" ]; then
		$SUDO_CMD rm -f ${TRAEFIK_BOOT_UNIT_PATH}.new 2>/dev/null
		echo "❌ The Traefik boot unit was not installed: $traefik_boot_failed failed" >&2
	else
		echo "Traefik starts at boot once the Swarm network is back ✅"
	fi
else
	echo "No systemd: Traefik relies on Docker's restart policy at boot"
fi
[ -z "$traefik_boot_failed" ]
`;

// The block for a setup that goes on without the unit: a failure is said,
// and the agent installs it before a later job (servers) or when it starts
// (the panel host).
export const traefikBootSetupOrWarn = () => `
if ! (${traefikBootSetup()}); then
	echo "⚠️ Traefik may not start by itself after a reboot until the agent installs its boot unit"
fi
`;

// Exit status of traefikBootUpdate when it could not install the unit yet.
const SKIPPED = 3;

// For servers set up before the unit existed. It needs root (or passwordless
// sudo), a running Docker and the Traefik container; without one of them it
// says which and exits with SKIPPED, so the agent tries again later.
export const traefikBootUpdate = () => `
if [ "$(id -u)" -eq 0 ]; then
	SUDO_CMD=""
elif sudo -n true 2>/dev/null; then
	SUDO_CMD="sudo -n"
else
	echo "skipped: no root access (root or passwordless sudo)"
	exit ${SKIPPED}
fi
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="$SUDO_CMD docker"
if ! $DOCKER info >/dev/null 2>&1; then
	echo "skipped: Docker is not running"
	exit ${SKIPPED}
fi
if ! $DOCKER container inspect ${TRAEFIK_CONTAINER} >/dev/null 2>&1; then
	echo "skipped: no ${TRAEFIK_CONTAINER} container yet"
	exit ${SKIPPED}
fi
${traefikBootSetup()}`;

const HOST_SETUP_ROLE = "host-setup";
const HOST_SETUP_LABEL = `panara-cloud.role=${HOST_SETUP_ROLE}`;
export const HOST_SETUP_TIMEOUT_MS = 2 * 60_000;

// The panel host's agent runs in a container, so it writes the unit from a
// short-lived privileged one in the host's namespaces, as the host terminal
// does.
export const hostNamespaceOptions = (
	image: string,
	script: string,
): Dockerode.ContainerCreateOptions => ({
	Image: image,
	Entrypoint: ["nsenter"],
	Cmd: [
		"--target=1",
		"--mount",
		"--uts",
		"--ipc",
		"--net",
		"--pid",
		"--",
		"sh",
		"-c",
		script,
	],
	// A TTY keeps the output plain text, without Docker's stream frames.
	Tty: true,
	AttachStdout: true,
	AttachStderr: true,
	Labels: {
		"panara-cloud.managed": "true",
		"panara-cloud.role": HOST_SETUP_ROLE,
	},
	HostConfig: {
		AutoRemove: true,
		Privileged: true,
		PidMode: "host",
		NetworkMode: "none",
	},
});

// A removal gets this long; a daemon that doesn't answer must not hold the
// setup, and the next run's sweep removes what is left.
export const REMOVE_TIMEOUT_MS = 15_000;

const removeWithin = (
	container: Dockerode.Container,
	ms = REMOVE_TIMEOUT_MS,
): Promise<void> =>
	withDeadline(
		container.remove({ force: true }).then(
			() => {},
			(error: { statusCode?: number }) => {
				// Already gone (AutoRemove) or being removed.
				if (error?.statusCode === 404 || error?.statusCode === 409) return;
				throw error;
			},
		),
		ms,
		() => new Error(`Docker did not remove it within ${ms / 1000}s`),
	);

const warnLeft = (id: string, error: unknown) =>
	console.warn(
		`Host setup container ${id.slice(0, 12)} not removed (${error instanceof Error ? error.message : String(error)}); the next run removes it`,
	);

// Ones left by an agent that stopped while they ran (AutoRemove only acts on
// exit), or whose removal failed.
export const removeHostSetups = async (
	docker: Dockerode,
	ms = REMOVE_TIMEOUT_MS,
) => {
	const left = await withDeadline(
		docker.listContainers({
			all: true,
			filters: { label: [HOST_SETUP_LABEL] },
		}),
		ms,
		() => new Error("no answer"),
	).catch(() => []);
	await Promise.all(
		left.map((info) =>
			removeWithin(docker.getContainer(info.Id), ms).catch((error) =>
				warnLeft(info.Id, error),
			),
		),
	);
};

export const runInHostNamespaces = async (
	docker: Dockerode,
	image: string,
	script: string,
	timeoutMs = HOST_SETUP_TIMEOUT_MS,
	removeTimeoutMs = REMOVE_TIMEOUT_MS,
): Promise<{ code: number; output: string }> => {
	let container: Dockerode.Container | undefined;
	let abandoned = false;
	let output = "";
	const lifecycle = async () => {
		const created = await docker.createContainer(
			hostNamespaceOptions(image, script),
		);
		container = created;
		// Created after the deadline: nobody waits for it any more.
		if (abandoned) {
			await removeWithin(created, removeTimeoutMs).catch((error) =>
				warnLeft(created.id ?? "", error),
			);
			throw new Error("abandoned");
		}
		// Both before start: with AutoRemove the container may be gone by the
		// time a later wait or attach would ask.
		const exited = created.wait({ condition: "next-exit" });
		exited.catch(() => {});
		const stream = await created.attach({
			stream: true,
			stdout: true,
			stderr: true,
		});
		stream.on("error", () => {});
		stream.on("data", (chunk: Buffer) => {
			output += chunk.toString("utf8");
		});
		await created.start();
		const { StatusCode } = (await exited) as { StatusCode: number };
		return StatusCode;
	};
	try {
		const code = await withDeadline(
			lifecycle(),
			timeoutMs,
			() =>
				new Error(
					`The host setup container did not finish within ${timeoutMs / 1000}s and was removed`,
				),
		);
		return { code, output: output.replace(/\r\n/g, "\n").trim() };
	} finally {
		abandoned = true;
		const left = container;
		if (left) {
			await removeWithin(left, removeTimeoutMs).catch((error) =>
				warnLeft(left.id ?? "", error),
			);
		}
	}
};

export type BootUnitResult = { installed: boolean; output: string };

// Installs the unit on a host that lacks it or has an older one; run after
// every agent start (the panel host) and before a server's first job.
// `installed: false` (no root, Docker down, no Traefik yet) is for a later
// try; any other failure throws.
export const ensureTraefikBootUnit = async (
	host: Host,
): Promise<BootUnitResult> => {
	let result: { code: number | null; output: string };
	if (host.kind === "ssh") {
		// Runs before a job, with no job to cancel it.
		result = await host.exec(traefikBootUpdate(), {
			signal: AbortSignal.timeout(HOST_SETUP_TIMEOUT_MS),
		});
		result.output = result.output.trim();
	} else {
		const docker = host.docker();
		const image = await ownImage(docker);
		if (!image) {
			return {
				installed: true,
				output: "The agent does not run in a container; skipped",
			};
		}
		await removeHostSetups(docker);
		result = await runInHostNamespaces(docker, image, traefikBootUpdate());
	}
	if (result.code === SKIPPED)
		return { installed: false, output: result.output };
	if (result.code !== 0) {
		throw new Error(result.output || `exit code ${result.code}`);
	}
	return { installed: true, output: result.output };
};
