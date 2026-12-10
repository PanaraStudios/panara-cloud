import type { Host } from "../host/types";
import { script } from "./script";
import { fromBase64, runScript } from "./shell";

const toInt = (value: unknown) =>
	Number.parseInt(String(value ?? "0"), 10) || 0;

const lineCount = (command: string) =>
	`$(${command} 2>/dev/null | wc -l | tr -d ' ')`;
const base64Of = (command: string) =>
	`$(${command} | base64 2>/dev/null | tr -d '\\n')`;
const freeColumn = (column: number) =>
	`$(free -b 2>/dev/null | awk '/^Mem:/{print $${column}}')`;
const rootDiskColumn = (column: number) =>
	`$(df -B1 / 2>/dev/null | awk 'NR==2{print $${column}}')`;
const inotifyLimit = (name: string) =>
	`$(cat /proc/sys/fs/inotify/${name} 2>/dev/null)`;

// Docker daemon log lines that point at a resource limit.
const DAEMON_TROUBLE = [
	"inotify",
	"too many open",
	"cannot allocate",
	"oom",
	"conntrack",
	"no space",
	"pids.max",
	"fork:",
	"resource temporarily unavailable",
	"could not find an available ip",
	"no available ip",
	"task allocation failure",
	"address already in use",
];

// A shell variable for the health JSON: `orZero` falls back to 0 when the
// command prints nothing, `text` is printed as a JSON string.
type Probe = {
	variable: string;
	value: string;
	field?: string;
	orZero?: boolean;
	text?: boolean;
};

const probes = (hours: number): Probe[] => [
	{ variable: "containerCount", value: lineCount("$DOCKER ps -a -q") },
	{
		variable: "serviceCount",
		value: lineCount("$DOCKER service ls --format '{{.Name}}'"),
	},
	{
		variable: "memTotal",
		field: "memTotalBytes",
		value: freeColumn(2),
		orZero: true,
	},
	{
		variable: "memUsed",
		field: "memUsedBytes",
		value: freeColumn(3),
		orZero: true,
	},
	{ variable: "cpuCount", value: "$(nproc 2>/dev/null)", orZero: true },
	{
		variable: "inotifyMaxWatches",
		value: inotifyLimit("max_user_watches"),
		orZero: true,
	},
	{
		variable: "inotifyMaxInstances",
		value: inotifyLimit("max_user_instances"),
		orZero: true,
	},
	{
		variable: "inotifyMaxQueued",
		field: "inotifyMaxQueuedEvents",
		value: inotifyLimit("max_queued_events"),
		orZero: true,
	},
	{
		variable: "inotifyCurrentInstances",
		value: lineCount("$SUDO find /proc/*/fd -lname 'anon_inode:inotify*'"),
	},
	{
		variable: "inotifyPersistedCount",
		value: lineCount("grep -rl inotify /etc/sysctl.conf /etc/sysctl.d/"),
	},
	{
		variable: "diskTotal",
		field: "diskTotalBytes",
		value: rootDiskColumn(2),
		orZero: true,
	},
	{
		variable: "diskUsed",
		field: "diskUsedBytes",
		value: rootDiskColumn(3),
		orZero: true,
	},
	{ variable: "networkCount", value: lineCount("$DOCKER network ls -q") },
	{
		variable: "daemonConfigB64",
		field: "daemonConfigBase64",
		value: base64Of(
			"$DOCKER info --format '{{json .DefaultAddressPools}}' 2>/dev/null",
		),
		text: true,
	},
	{
		variable: "daemonLogsToEpoch",
		value: "$(date +%s 2>/dev/null)",
		orZero: true,
	},
	{
		variable: "daemonLogsFromEpoch",
		value: `$((daemonLogsToEpoch - ${hours} * 3600))`,
	},
	{
		variable: "daemonErrorsB64",
		field: "daemonErrorsBase64",
		value: base64Of(
			`$SUDO journalctl -u docker --no-pager --since "${hours} hours ago" 2>/dev/null | grep -iE "${DAEMON_TROUBLE.join("|")}" | tail -n 50`,
		),
		text: true,
	},
];

// The order the JSON lists its fields in, which isn't the order they're read.
const PRINTED = [
	"containerCount",
	"serviceCount",
	"memTotalBytes",
	"memUsedBytes",
	"cpuCount",
	"inotifyMaxWatches",
	"inotifyMaxInstances",
	"inotifyMaxQueuedEvents",
	"inotifyCurrentInstances",
	"inotifyPersistedCount",
	"diskTotalBytes",
	"diskUsedBytes",
	"networkCount",
	"daemonConfigBase64",
	"daemonErrorsBase64",
	"daemonLogsFromEpoch",
	"daemonLogsToEpoch",
];

// Read-only and in one round trip; a check that fails reports 0 or nothing
// without failing the others.
const healthScript = (hours: number) => {
	const all = probes(hours);
	const assignments = all.map(({ variable, value, orZero }) =>
		orZero
			? `${variable}=${value}; [ -z "$${variable}" ] && ${variable}=0`
			: `${variable}=${value}`,
	);
	const printed = PRINTED.map((field) => {
		const probe = all.find((p) => (p.field ?? p.variable) === field);
		if (!probe) throw new Error(`No health probe for ${field}`);
		return probe;
	});
	const format = printed
		.map(({ field, variable, text }) => {
			const name = field ?? variable;
			return text ? `"${name}":"%s"` : `"${name}":%s`;
		})
		.join(",");
	const values = printed.map(({ variable }) => `"$${variable}"`).join(" ");
	return script([...assignments, `printf '{${format}}\\n' ${values}`]);
};

export const getSubnetCapacity = (
	subnet: string | undefined,
): number | null => {
	const prefix = Number.parseInt(subnet?.split("/")[1] ?? "", 10);
	if (!(prefix >= 0 && prefix <= 32)) return null;
	// Less the network and broadcast addresses, which /31 and /32 don't leave.
	return prefix >= 31 ? 0 : 2 ** (32 - prefix) - 2;
};

type NetworkInspect = (options?: {
	verbose?: boolean;
}) => Promise<{ Containers?: Record<string, unknown> }>;

// IP use of every bridge and overlay network, the platform's own included:
// a full panara-cloud-network stops every deploy.
const networksIpUsage = async (host: Host) => {
	const docker = host.docker();
	const networks = await docker.listNetworks();
	const usage = await Promise.all(
		networks
			.filter(({ Driver }) => Driver === "bridge" || Driver === "overlay")
			.map(async ({ Name, Driver, IPAM }) => {
				const subnet =
					IPAM?.Config?.map((config) => config.Subnet).find(
						(candidate) => candidate && !candidate.includes(":"),
					) ?? null;
				const capacity = getSubnetCapacity(subnet ?? undefined);
				const network = docker.getNetwork(Name) as unknown as {
					inspect: NetworkInspect;
				};
				// Only a verbose inspect lists an overlay's containers on other nodes.
				const containersInUse = await network
					.inspect(Driver === "overlay" ? { verbose: true } : undefined)
					.then(({ Containers }) => Object.keys(Containers ?? {}).length)
					.catch(() => 0);
				return {
					name: Name,
					driver: Driver,
					subnet,
					containersInUse,
					capacity,
					percentUsed: capacity
						? Math.round((containersInUse / capacity) * 100)
						: null,
				};
			}),
	);
	const rank = (percent: number | null) => percent ?? -1;
	return usage
		.sort((a, b) => rank(b.percentUsed) - rank(a.percentUsed))
		.slice(0, 500);
};

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text) ?? null;
	} catch {
		return null;
	}
};

// Server health, without the per-org reservation summary, which needs
// application data and is added by the applications domain.
export const getServerHealth = async (host: Host, sinceHours = 24) => {
	const hours = Math.max(1, Math.min(168, Math.floor(sinceHours)));
	const output = await runScript(host, healthScript(hours));
	const json = output
		.trim()
		.split("\n")
		.findLast((line) => line.startsWith("{"));
	if (!json) throw new Error("Could not parse server health output");
	const report = JSON.parse(json) as Record<string, string | number>;
	const number = (field: string) => toInt(report[field]);
	const decoded = (field: string) => fromBase64(String(report[field] ?? ""));
	const pools = decoded("daemonConfigBase64").trim();
	const usage = await networksIpUsage(host).then(
		(rows) => ({ rows, error: undefined as string | undefined }),
		(error: unknown) => ({
			rows: [],
			error:
				error instanceof Error ? error.message : "Failed to read network usage",
		}),
	);
	return {
		checkedAt: new Date().toISOString(),
		containers: {
			containerCount: number("containerCount"),
			serviceCount: number("serviceCount"),
		},
		resources: {
			memTotalBytes: number("memTotalBytes"),
			memUsedBytes: number("memUsedBytes"),
			cpuCount: number("cpuCount"),
		},
		inotify: {
			maxWatches: number("inotifyMaxWatches"),
			maxInstances: number("inotifyMaxInstances"),
			maxQueuedEvents: number("inotifyMaxQueuedEvents"),
			currentInstances: number("inotifyCurrentInstances"),
			persisted: number("inotifyPersistedCount") > 0,
		},
		disk: {
			totalBytes: number("diskTotalBytes"),
			usedBytes: number("diskUsedBytes"),
		},
		dockerNetworks: {
			count: number("networkCount"),
			addressPools: pools ? parseJson(pools) : null,
			usage: usage.rows,
			usageError: usage.error,
		},
		daemonErrors: decoded("daemonErrorsBase64")
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean),
		daemonLogsWindow:
			number("daemonLogsToEpoch") > 0
				? {
						fromEpoch: number("daemonLogsFromEpoch"),
						toEpoch: number("daemonLogsToEpoch"),
					}
				: null,
		reservation: null,
	};
};
