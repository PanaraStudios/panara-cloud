// Host-side names and paths. Panara Cloud owns /etc/panara-cloud on every server.
export const BASE_PATH = "/etc/panara-cloud";

export const paths = {
	base: BASE_PATH,
	traefik: `${BASE_PATH}/traefik`,
	traefikDynamic: `${BASE_PATH}/traefik/dynamic`,
	certificates: `${BASE_PATH}/traefik/dynamic/certificates`,
	logs: `${BASE_PATH}/logs`,
	applications: `${BASE_PATH}/applications`,
	compose: `${BASE_PATH}/compose`,
	// Outside every compose directory, so no untrusted bind can reach it.
	composeState: `${BASE_PATH}/compose-state`,
	ssh: `${BASE_PATH}/ssh`,
	monitoring: `${BASE_PATH}/monitoring`,
	registry: `${BASE_PATH}/registry`,
	schedules: `${BASE_PATH}/schedules`,
	volumeBackups: `${BASE_PATH}/volume-backups`,
	patchRepos: `${BASE_PATH}/patch-repos`,
} as const;

export {
	NETWORK_NAME,
	RESERVED_PORTS,
} from "../../../../packages/backend/convex/lib/composePolicy";
export const TRAEFIK_CONTAINER = "panara-cloud-traefik";
export const PANARA_CLOUD_LABEL = "panara-cloud.managed";

// Traefik's Docker provider reads the labels of every running container,
// and a container inherits the labels baked into its image: an image with
// traefik.* labels would route itself, to another service's host name or
// to Traefik's own API, past every check the panel makes. A container that
// needs no Traefik labels carries this one, which replaces the image's.
// On a Swarm service it belongs on the task template: the Docker provider
// reads the task's container, where the image's labels are, and not the
// service. Lower case matters: Traefik folds the case of label keys and
// the last spelling in byte order wins, which is the all-lower-case one.
export const HIDDEN_FROM_TRAEFIK = { "traefik.enable": "false" } as const;
