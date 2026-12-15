import type { Host } from "../../host/types";
import { hasCommand, ifThen, reportFlag, script, section } from "../script";
import { keyValues, runScript, splitSections } from "../shell";
import { isTrue, ufwState } from "./common";

const epochMs = (seconds: string | undefined) =>
	seconds ? Number(seconds) * 1000 : null;

type PortRisk = "critical" | "high" | "medium" | "info";

// Ports worth naming, by risk; anything else listening is "medium".
const PORTS_BY_RISK: Record<
	Exclude<PortRisk, "medium">,
	Record<string, string>
> = {
	critical: { "tcp/2375": "Docker API (unencrypted)" },
	high: {
		"tcp/2376": "Docker API (TLS)",
		"tcp/2377": "Docker Swarm management",
		"tcp/7946": "Docker Swarm node communication",
		"udp/7946": "Docker Swarm node communication",
		"udp/4789": "Docker Swarm overlay network (VXLAN)",
		"tcp/8080": "Traefik dashboard",
		"tcp/5432": "PostgreSQL",
		"tcp/3306": "MySQL / MariaDB",
		"tcp/27017": "MongoDB",
		"tcp/6379": "Redis",
	},
	info: {
		"tcp/22": "SSH",
		"tcp/80": "HTTP (Traefik)",
		"tcp/443": "HTTPS (Traefik)",
		"udp/443": "HTTP/3 (Traefik)",
		"tcp/4500": "Panara Cloud monitoring",
	},
};

const KNOWN_PORTS = new Map(
	Object.entries(PORTS_BY_RISK).flatMap(([risk, ports]) =>
		Object.entries(ports).map(
			([key, label]) => [key, { label, risk: risk as PortRisk }] as const,
		),
	),
);

const RISK_RANK: PortRisk[] = ["critical", "high", "medium", "info"];

// `name<TAB>ports` rows from docker ps / service ls, keyed by "proto/port".
const publishedPorts = (rows: string[] = []) =>
	rows.flatMap((row) => {
		const [name, published = ""] = row.split("\t");
		if (!name) return [];
		return [...published.matchAll(/:(\d+)->\d+\/(tcp|udp)/g)].map(
			([, port, protocol]) => [`${protocol}/${port}`, name] as const,
		);
	});

const isLoopback = (address: string) =>
	address.startsWith("127.") || address === "::1" || address === "localhost";

type Listener = {
	protocol: string;
	port: number;
	address: string;
	process: string | null;
};

// One `ss -H -tulpn` row: netid, state, queues, local address, peer, process.
const listener = (row: string): Listener | null => {
	const fields = row.trim().split(/\s+/);
	const [protocol, , , , local] = fields;
	if ((protocol !== "tcp" && protocol !== "udp") || !local) return null;
	const colon = local.lastIndexOf(":");
	const port = Number.parseInt(local.slice(colon + 1), 10);
	const address = local
		.slice(0, colon)
		.replace(/^\[|\]$/g, "")
		.replace(/%.*$/, "");
	if (Number.isNaN(port) || isLoopback(address)) return null;
	const owner = /users:\(\("([^"]+)"/.exec(fields.slice(6).join(" "));
	return { protocol, port, address, process: owner?.[1] ?? null };
};

const exposedPort = (
	{ address, ...where }: Listener,
	dockerName: string | null,
) => {
	const known = KNOWN_PORTS.get(`${where.protocol}/${where.port}`);
	return {
		...where,
		addresses: [address],
		dockerName,
		label: known?.label ?? null,
		risk: known?.risk ?? ("medium" as PortRisk),
	};
};

const exposedPortsScript = script([
	section("ss"),
	"$SUDO ss -H -tulpn 2>/dev/null || true",
	section("containers"),
	"$DOCKER ps --format '{{.Names}}\t{{.Ports}}' 2>/dev/null || true",
	section("services"),
	"$DOCKER service ls --format '{{.Name}}\t{{.Ports}}' 2>/dev/null || true",
	section("ufw"),
	...ifThen(
		hasCommand("ufw"),
		[
			'echo "installed=true"',
			reportFlag(
				"active",
				'$SUDO ufw status verbose 2>/dev/null | grep -q "^Status: active"',
			),
			`echo "defaultIncoming=$($SUDO ufw status verbose 2>/dev/null | awk '/^Default:/ { print $2; exit }')"`,
		],
		['echo "installed=false"'],
	),
]);

export const getExposedPorts = async (host: Host) => {
	const sections = splitSections(await runScript(host, exposedPortsScript));
	// A container's own mapping wins over the service that created it.
	const owners = new Map<string, string>([
		...publishedPorts(sections.services),
		...publishedPorts(sections.containers),
	]);
	const byKey = new Map<string, ReturnType<typeof exposedPort>>();
	for (const row of sections.ss ?? []) {
		const found = listener(row);
		if (!found) continue;
		const key = `${found.protocol}/${found.port}`;
		const seen = byKey.get(key);
		if (!seen) byKey.set(key, exposedPort(found, owners.get(key) ?? null));
		else if (!seen.addresses.includes(found.address)) {
			seen.addresses.push(found.address);
		}
	}
	const ufw = keyValues(sections.ufw);
	return {
		ports: [...byKey.values()].sort(
			(a, b) =>
				RISK_RANK.indexOf(a.risk) - RISK_RANK.indexOf(b.risk) ||
				a.port - b.port,
		),
		ufw: ufwState(ufw, null),
	};
};

const pendingUpdatesScript = script([
	"APT_OK=true",
	'APT_OUT=""',
	...ifThen(hasCommand("apt-get"), [
		"APT_OUT=$(apt list --upgradable 2>/dev/null) || APT_OK=false",
	]),
	section("status"),
	reportFlag("supported", hasCommand("apt-get")),
	reportFlag("rebootRequired", "[ -f /var/run/reboot-required ]"),
	'echo "checkSucceeded=$APT_OK"',
	`echo "listsUpdatedAt=$(find /var/lib/apt/lists -maxdepth 1 -type f -name '*Packages*' -printf '%T@\\n' 2>/dev/null | sort -n | tail -n 1 | cut -d. -f1)"`,
	section("pending"),
	`printf '%s\\n' "$APT_OUT" | grep -- "-security" | cut -d/ -f1 || true`,
	section("reboot"),
	"cat /var/run/reboot-required.pkgs 2>/dev/null | sort -u || true",
]);

export const getPendingUpdates = async (host: Host) => {
	const sections = splitSections(await runScript(host, pendingUpdatesScript));
	const status = keyValues(sections.status);
	return {
		supported: isTrue(status, "supported"),
		rebootRequired: isTrue(status, "rebootRequired"),
		checkSucceeded: isTrue(status, "checkSucceeded"),
		listsUpdatedAt: epochMs(status.listsUpdatedAt),
		pendingSecurityUpdates: (sections.pending ?? []).slice(0, 1000),
		rebootRequiredBy: (sections.reboot ?? []).slice(0, 1000),
	};
};
