import { describe, expect, test } from "vitest";
import { addedHostFeatures, composeHostFeatures } from "./composeHostFeatures";

// Compose files that reach the host; each must count as host access.
const HOST_ACCESS: Record<string, string> = {
	relativeBindEscapes:
		"services:\n  web:\n    image: alpine\n    volumes:\n      - ../../../../../:/host\n",
	envDefaultBind:
		"services:\n  web:\n    image: alpine\n    volumes:\n      - ${HOST_ROOT:-/}:/host\n",
	mergeKeyPrivileged:
		"x-host: &host\n  privileged: true\n  pid: host\nservices:\n  web:\n    image: alpine\n    <<: *host\n",
	interpolatedPrivileged:
		"services:\n  web:\n    image: alpine\n    privileged: ${P:-true}\n",
	topLevelVolumeDriverOptsBind:
		"services:\n  web:\n    image: alpine\n    volumes:\n      - rootfs:/host\nvolumes:\n  rootfs:\n    driver_opts:\n      type: none\n      o: bind\n      device: /\n",
	configFromHostFile:
		"services:\n  web:\n    image: alpine\n    configs: [shadow]\nconfigs:\n  shadow:\n    file: /etc/shadow\n",
	volumesFromContainer:
		"services:\n  web:\n    image: alpine\n    volumes_from:\n      - container:panara-cloud-traefik\n",
	buildHostNetworkPrivileged:
		"services:\n  web:\n    build:\n      context: .\n      network: host\n      privileged: true\n",
	includeHostFile:
		"include:\n  - /srv/other/compose.yml\nservices:\n  web:\n    image: alpine\n",
	extendsHostFile:
		"services:\n  web:\n    extends:\n      file: /srv/other/compose.yml\n      service: root\n",
	deviceCgroupRules:
		"services:\n  web:\n    image: alpine\n    device_cgroup_rules: ['a *:* rwm']\n",
	lifecycleHookPrivileged:
		"services:\n  web:\n    image: alpine\n    post_start:\n      - command: id\n        privileged: true\n",
	useApiSocket:
		"services:\n  web:\n    image: alpine\n    use_api_socket: true\n",
	cgroupParent: "services:\n  web:\n    image: alpine\n    cgroup_parent: /\n",
	envFileFromHost:
		"services:\n  web:\n    image: alpine\n    env_file: /etc/panara-cloud/.env\n",
	relativeBindInside:
		"services:\n  web:\n    image: alpine\n    volumes:\n      - ./data:/data\n",
	absoluteBind:
		"services:\n  web:\n    image: alpine\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n",
	interpolatedNetworkMode:
		"services:\n  web:\n    image: alpine\n    network_mode: ${MODE}\n",
};

describe("compose host access", () => {
	for (const [name, content] of Object.entries(HOST_ACCESS)) {
		test(`${name} counts`, () => {
			expect([...composeHostFeatures(content)]).not.toEqual([]);
			expect(
				addedHostFeatures("services:\n  web:\n    image: alpine\n", content)
					.length,
			).toBeGreaterThan(0);
		});
	}

	test("an ordinary service and named volumes don't", () => {
		expect([
			...composeHostFeatures(
				"services:\n  web:\n    image: nginx:alpine\n    restart: always\n    volumes:\n      - data:/data\n    ports: ['8080:80']\nvolumes:\n  data: {}\n",
			),
		]).toEqual([]);
		expect([...composeHostFeatures("")]).toEqual([]);
	});

	test("Traefik routers count unless they route the service's own domains", () => {
		const routed =
			"services:\n  web:\n    image: nginx\n    labels:\n      - traefik.http.routers.web.rule=Host(`shop.example.com`)\n";
		expect([...composeHostFeatures(routed)]).not.toEqual([]);
		expect([...composeHostFeatures(routed, ["shop.example.com"])]).toEqual([]);
	});

	test("an unreadable file counts as a change of its own", () => {
		expect([...composeHostFeatures("services: [")]).toEqual([
			"unreadable compose file",
		]);
	});
});
