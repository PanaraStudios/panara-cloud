import { describe, expect, test } from "vitest";
import {
	addedHostFeatures,
	composeHostFeatures,
	composePanelVolumes,
} from "./composeHostFeatures";

// 40 levels of anchors, each merging the one before twice: about a
// kilobyte that stands for 2^40 values.
const EXPANDING = `${[
	"l0: &l0 {a: 1}",
	...Array.from(
		{ length: 40 },
		(_, i) => `l${i + 1}: &l${i + 1} {<<: [*l${i}, *l${i}]}`,
	),
].join("\n")}\nservices: {}\n`;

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
	logDriverSyslog:
		"services:\n  web:\n    image: alpine\n    logging:\n      driver: syslog\n      options:\n        syslog-address: udp://127.0.0.1:5514\n",
	logDriverFromAnAnchor:
		"x-logs: &logs\n  driver: fluentd\nservices:\n  web:\n    image: alpine\n    logging: *logs\n",
	logDriverFromAMergedBlock:
		"x-common: &common\n  logging:\n    driver: journald\nservices:\n  web:\n    <<: *common\n    image: alpine\n",
	logBufferOnTheDefaultDriver:
		"services:\n  web:\n    image: alpine\n    logging:\n      options:\n        mode: non-blocking\n        max-buffer-size: 4g\n",
	interpolatedLogDriver:
		"services:\n  web:\n    image: alpine\n    logging:\n      driver: ${LOG_DRIVER:-json-file}\n",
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

	test("log files with a size limit don't, a log driver that reaches the host does", () => {
		const logging = (block: string) =>
			`services:\n  web:\n    image: nginx:alpine\n    logging:\n${block}`;
		const rotated = logging(
			"      driver: json-file\n      options:\n        max-size: 10m\n        max-file: '3'\n",
		);
		expect([...composeHostFeatures(rotated)]).toEqual([]);
		expect([...composeHostFeatures(logging("      driver: local\n"))]).toEqual(
			[],
		);
		expect(
			addedHostFeatures(
				rotated,
				logging(
					"      driver: syslog\n      options:\n        syslog-address: udp://127.0.0.1:5514\n",
				),
			),
		).toEqual([
			"services.web.logging: log driver syslog",
			"services.web.logging: log driver option syslog-address",
		]);
	});

	test("a bind inside another bind adds nothing beyond the two binds", () => {
		expect([
			...composeHostFeatures(
				"services:\n  web:\n    image: alpine\n    volumes:\n      - ./data:/data\n      - ./data/x:/m\n",
			),
		]).toEqual([
			'services.web.volumes: host path "./data" is outside the service\'s directory',
			'services.web.volumes: host path "./data/x" is outside the service\'s directory',
		]);
	});

	test("a network that takes one of the panel's names counts, another name of its own doesn't", () => {
		const named = (name: string) =>
			`services:\n  web:\n    image: alpine\n    networks: [n]\nnetworks:\n  n:\n    name: ${name}\n`;
		expect([...composeHostFeatures(named("panara-cloud-network"))]).toEqual([
			'networks.n: name "panara-cloud-network" is not this service\'s own network; remove the name',
		]);
		expect([...composeHostFeatures(named("backend"))]).toEqual([]);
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

	test("a file whose merge keys expand without bound is unreadable, at once", () => {
		const started = performance.now();
		expect([...composeHostFeatures(EXPANDING)]).toEqual([
			"unreadable compose file",
		]);
		expect(
			addedHostFeatures(EXPANDING, "services:\n  web:\n    image: alpine\n"),
		).toEqual([]);
		expect(() => composePanelVolumes(EXPANDING)).toThrow(
			/^Once its anchors and merge keys \(<<\) are written out, the file is larger than 512 KiB/,
		);
		expect(performance.now() - started).toBeLessThan(2000);
	});

	test("a block merged into 30 services counts in every one of them", () => {
		const shared = (block: string) =>
			[
				"x-common: &common",
				block,
				"services:",
				...Array.from({ length: 30 }, (_, i) => [
					`  app${i}:`,
					"    <<: *common",
					"    image: alpine",
				]).flat(),
			].join("\n");
		expect([...composeHostFeatures(shared("  restart: always"))]).toEqual([]);
		expect(composePanelVolumes(shared("  restart: always"))).toEqual([]);
		expect(composeHostFeatures(shared("  privileged: true")).size).toBe(30);
		expect(
			composePanelVolumes(
				shared("  volumes_from: ['container:panara-cloud-traefik']"),
			),
		).toHaveLength(30);
	});
});
