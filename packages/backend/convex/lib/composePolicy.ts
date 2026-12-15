// The compose settings that reach the host itself (privileged containers,
// host namespaces, host paths, the Docker socket, raw Traefik routers for
// domains the service doesn't own). Shared by the agent, which refuses them
// for untrusted deploys (apps/agent/src/compose/policy.ts), and the backend,
// which asks for a step-up before one is added (lib/composeHostFeatures.ts),
// so the two can't drift apart. The agent bundles this file, so it imports
// only lib/dockerSwarm.ts, which imports nothing.

import { logDriverTrustProblems } from "./dockerSwarm";

export const NETWORK_NAME = "panara-cloud-network";

// Traefik's entrypoints, SSH and the panel's no-domain ports (install.sh
// defaults); a service publishing one would take over the panel's traffic.
export const RESERVED_PORTS = new Set([
	22, 80, 443, 3000, 3210, 3211, 6791, 7100,
]);

// The volumes that hold the panel itself: Convex's database and the agent's
// Docker client config (registry logins, and CLI plugins the agent runs as
// root). No service may mount them, trusted or not. Other panara-cloud-*
// volumes are reserved for the instance administrator.
export const PANEL_VOLUMES: ReadonlySet<string> = new Set([
	"panara-cloud-convex-data",
	"panara-cloud-docker-config",
]);

export const isReservedVolumeName = (name: string) =>
	/^panara[-_.]?cloud/i.test(name.trim());

// node:path's posix.normalize and posix.resolve (absolute directories).
const normalize = (path: string): string => {
	const absolute = path.startsWith("/");
	const out: string[] = [];
	for (const segment of path.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (out.length && out[out.length - 1] !== "..") out.pop();
			else if (!absolute) out.push("..");
		} else out.push(segment);
	}
	const joined = out.join("/");
	const result = absolute ? `/${joined}` : joined || ".";
	return path.endsWith("/") && result !== "/" ? `${result}/` : result;
};

const resolve = (dir: string, path: string): string =>
	normalize(path.startsWith("/") ? path : `${dir}/${path}`).replace(
		/(.)\/+$/,
		"$1",
	);

export type UntrustedScope = {
	// The service's /etc/panara-cloud/compose/<appName>, which holds code/
	// and files/.
	base: string;
	// Directories relative paths are resolved against (project directory
	// and the compose file's directory).
	relativeTo: string[];
	// Hosts of the service's own domains.
	ownedHosts: string[];
	// The compose project / stack name; volumes and networks the service
	// creates are named after it.
	appName?: string;
	// Absolute paths of the service's file mounts under files/.
	fileMounts?: string[];
	// Host paths resolved with realpath on the host (symlinks followed).
	realPaths?: Map<string, string>;
	// Names the panel's own containers answer to on the shared network that
	// do not start with panara-cloud (services named in the agent's
	// environment); those that do are reserved on every network.
	panelNames?: string[];
	// Docker names of the panel networks an owner or admin attached to the
	// service's services ("Service networks"); the agent declares them as
	// external networks.
	attachedNetworks?: string[];
};

// Docker's default capability set: adding these back is harmless.
const DEFAULT_CAPS = new Set([
	"AUDIT_WRITE",
	"CHOWN",
	"DAC_OVERRIDE",
	"FOWNER",
	"FSETID",
	"KILL",
	"MKNOD",
	"NET_BIND_SERVICE",
	"NET_RAW",
	"SETFCAP",
	"SETGID",
	"SETPCAP",
	"SETUID",
	"SYS_CHROOT",
]);

const NAMESPACE_KEYS = [
	"network_mode",
	"pid",
	"ipc",
	"uts",
	"userns_mode",
	"cgroup",
];
const PRIVATE_NAMESPACE =
	/^(|none|bridge|default|private|shareable|service:[A-Za-z0-9_.-]+)$/;

// Service keys an untrusted compose may use. Anything else (runtime,
// cgroup_parent, use_api_socket, provider, gpus, credential_spec, ...) is
// refused so new Compose features that reach the host are denied by default.
const SERVICE_KEYS = new Set([
	"annotations",
	"attach",
	"blkio_config",
	"build",
	"cap_add",
	"cap_drop",
	"command",
	"configs",
	"container_name",
	"cpu_count",
	"cpu_percent",
	"cpu_period",
	"cpu_quota",
	"cpu_rt_period",
	"cpu_rt_runtime",
	"cpu_shares",
	"cpus",
	"cpuset",
	"depends_on",
	"deploy",
	"develop",
	"devices",
	"device_cgroup_rules",
	"dns",
	"dns_opt",
	"dns_search",
	"domainname",
	"entrypoint",
	"env_file",
	"environment",
	"expose",
	"extends",
	"external_links",
	"extra_hosts",
	"group_add",
	"healthcheck",
	"hostname",
	"image",
	"init",
	"label_file",
	"labels",
	"links",
	"logging",
	"mac_address",
	"mem_limit",
	"mem_reservation",
	"mem_swappiness",
	"memswap_limit",
	"networks",
	"oom_kill_disable",
	"oom_score_adj",
	"pids_limit",
	"platform",
	"ports",
	"post_start",
	"pre_stop",
	"privileged",
	"profiles",
	"pull_policy",
	"read_only",
	"restart",
	"scale",
	"secrets",
	"security_opt",
	"shm_size",
	"stdin_open",
	"stop_grace_period",
	"stop_signal",
	"storage_opt",
	"sysctls",
	"tmpfs",
	"tty",
	"ulimits",
	"user",
	"volumes",
	"volumes_from",
	"working_dir",
	...NAMESPACE_KEYS,
]);
const TOP_LEVEL_KEYS = new Set([
	"version",
	"name",
	"services",
	"networks",
	"volumes",
	"configs",
	"secrets",
	"include",
]);
// What a named volume's `driver_opts.type` may be: a network share or
// memory, neither of which names a folder of the host.
const VOLUME_TYPES = new Set(["nfs", "nfs4", "tmpfs"]);
const BUILD_DENIED = ["ssh", "privileged", "entitlements", "network"];

// A build cache entry (`type=local,src=...` or `dest=...`) that Docker
// reads from or writes to a folder on the host, as root and wherever the
// entry says.
const isLocalCache = (entry: unknown) =>
	String(entry)
		.replace(/"/g, "")
		.split(/[,\n]/)
		.some((field) => /^\s*type\s*=\s*local\s*$/i.test(field));

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

const asList = (value: unknown): unknown[] =>
	Array.isArray(value)
		? value
		: value === undefined || value === null
			? []
			: [value];

// A `ulimits` block that raises RLIMIT_RTPRIO above 0: with it a process
// needs no capability to make itself SCHED_FIFO, which runs ahead of every
// ordinary process on the server and is not held back by a CPU limit.
const allowsRealTime = (ulimits: unknown) => {
	if (!isRecord(ulimits)) return false;
	const limit = ulimits.rtprio;
	return (isRecord(limit) ? [limit.soft, limit.hard] : [limit]).some(
		(value) => value !== undefined && value !== null && Number(value) !== 0,
	);
};
const REAL_TIME =
	"ulimits.rtprio lets a process take real-time priority over everything else on the server";

const isTrue = (value: unknown) =>
	value !== undefined &&
	value !== null &&
	value !== false &&
	!/^(false|no|off|0|)$/i.test(String(value).trim());

const isReservedName = isReservedVolumeName;

const ROUTER_RULE = /^traefik\.(http|tcp|udp)\.routers\.[^.]+\.rule$/i;
// Traefik's own services (api@internal, dashboard@internal, rest@internal,
// ping@internal, ...) answer whatever names them, with no password: a
// router's `service`, under http, tcp or udp, and the service an `errors`
// middleware answers with. No label of a service has a reason to end so.
const TRAEFIK_LABEL = /^\s*traefik\./i;
const INTERNAL_SERVICE = /@internal\s*$/i;

// The middleware with which Traefik proves to the panel's web server that a
// request came through the panel's own router
// (apps/agent/src/infra/traefik/config.ts). A router of anyone else's that
// named it would hand that proof to whatever it routes to.
export const VIA_MIDDLEWARE = "panara-cloud-via";
export const namesViaMiddleware = (value: string) =>
	value.toLowerCase().includes(VIA_MIDDLEWARE);
const HOST_CALL = /^(Host|HostSNI)\(\s*([^()]*?)\s*\)/;

const labelEntries = (labels: unknown): [string, string][] => {
	if (Array.isArray(labels)) {
		return labels.map((label) => {
			const text = String(label);
			const at = text.indexOf("=");
			return at === -1 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
		});
	}
	if (isRecord(labels)) {
		return Object.entries(labels).map(([k, v]) => [k, String(v ?? "")]);
	}
	return [];
};

const ONLY_OWN_HOSTS =
	"must match only this service's domains: Host(...) of its domains, optionally && further matchers, alternatives joined with ||";

// Splits on `op` outside parentheses and quoted strings; null when the
// rule is unbalanced.
const splitTopLevel = (rule: string, op: string): string[] | null => {
	const parts: string[] = [];
	let depth = 0;
	let quote = "";
	let start = 0;
	for (let i = 0; i < rule.length; i++) {
		const c = rule[i] as string;
		if (quote) {
			if (c === quote) quote = "";
			continue;
		}
		if (c === "`" || c === '"' || c === "'") quote = c;
		else if (c === "(") depth++;
		else if (c === ")") {
			depth--;
			if (depth < 0) return null;
		} else if (depth === 0 && rule.startsWith(op, i)) {
			parts.push(rule.slice(start, i).trim());
			start = i + op.length;
			i += op.length - 1;
		}
	}
	if (depth !== 0 || quote) return null;
	parts.push(rule.slice(start).trim());
	return parts;
};

// Every `||` alternative must be a conjunction containing a plain
// Host()/HostSNI() of owned hosts; the other `&&` matchers can only narrow
// it. So `Host(own) && PathPrefix(/api)` passes, while
// `Host(own) || PathPrefix(/)`, `!Host(own)` or HostRegexp don't.
const ruleProblem = (
	rule: string,
	owned: ReadonlySet<string>,
): string | null => {
	const alternatives = splitTopLevel(rule, "||");
	if (!alternatives) return ONLY_OWN_HOSTS;
	const foreign = new Set<string>();
	for (const alternative of alternatives) {
		const conjuncts = splitTopLevel(alternative, "&&") ?? [];
		let anchored = false;
		for (const conjunct of conjuncts) {
			const match = HOST_CALL.exec(conjunct);
			if (!match || match[0].length !== conjunct.length) continue;
			const hosts: string[] = [];
			for (const arg of (match[2] ?? "").split(",")) {
				const quoted = /^([`"'])([^`"']+)\1$/.exec(arg.trim());
				if (!quoted) return ONLY_OWN_HOSTS;
				hosts.push((quoted[2] ?? "").toLowerCase());
			}
			for (const host of hosts) if (!owned.has(host)) foreign.add(host);
			anchored = true;
		}
		if (!anchored) return ONLY_OWN_HOSTS;
	}
	return foreign.size
		? `routes ${[...foreign].join(", ")}, which is not one of this service's domains`
		: null;
};

// What a container label may not say on an untrusted deploy, null when it
// is fine. The compose file's labels are held to it here; the labels baked
// into an image reach the container the same way, so the agent holds those
// to it as well (apps/agent/src/compose/imageLabels.ts).
export const traefikLabelProblem = (
	key: string,
	value: string,
	owned: ReadonlySet<string>,
): string | null => {
	if (TRAEFIK_LABEL.test(key) && INTERNAL_SERVICE.test(value)) {
		return `names ${value.trim()}, a service of Traefik itself`;
	}
	if (TRAEFIK_LABEL.test(key) && namesViaMiddleware(value)) {
		return `names ${VIA_MIDDLEWARE}, a middleware only the panel's own routes use`;
	}
	return ROUTER_RULE.test(key) ? ruleProblem(value, owned) : null;
};

const publishedPorts = (port: unknown): number[] => {
	let published: string;
	if (isRecord(port)) {
		published = String(port.published ?? "");
	} else {
		const text = String(port).replace(/\/(tcp|udp|sctp)$/i, "");
		const parts = text.startsWith("[")
			? text.replace(/^\[[^\]]*\]:/, "").split(":")
			: text.split(":");
		if (parts.length < 2) return [];
		published = parts.at(-2) ?? "";
	}
	const range = /^(\d+)(?:-(\d+))?$/.exec(published.trim());
	if (!range) return published.trim() ? [Number.NaN] : [];
	const from = Number(range[1]);
	const to = Number(range[2] ?? range[1]);
	const ports: number[] = [];
	for (let p = from; p <= Math.min(to, from + 65535); p++) ports.push(p);
	return ports;
};

// What docker compose and Docker always fetch. Anything else written like
// a URL (`xx://../..`, `git@../..`, an upper-case scheme, a git URL that
// does not parse) is left as it is by `docker compose config` and then read
// as a path in the folder Docker runs in, so it is checked as one.
const isUrl = (value: string) => /^https?:\/\//.test(value);

// Every host path the policy checks, so the caller can resolve them on the
// host (realpath) and pass them back as `realPaths`.
export const composeHostPaths = (
	spec: object,
	scope: UntrustedScope,
): string[] => {
	const found = new Set<string>();
	composePolicyProblems(spec, { ...scope, realPaths: undefined }, (path) =>
		found.add(path),
	);
	return [...found];
};

// A service's `logging`, held to the rule for a Swarm service's log driver
// (lib/dockerSwarm.ts): other drivers send what a container prints from the
// host's own network and with its credentials. Options given without a
// driver go to the daemon's default one, so they are checked all the same.
const loggingProblems = (logging: unknown): string[] => {
	if (logging === undefined || logging === null) return [];
	if (!isRecord(logging)) return ["not a mapping"];
	const options = logging.options ?? {};
	if (!isRecord(options)) return ["options are not a mapping"];
	return logDriverTrustProblems({
		Name: String(logging.driver ?? "").trim() || "json-file",
		Options: Object.entries(options).map(([key, value]) => ({
			key,
			value: String(value ?? ""),
		})),
	});
};

export type SharedName = {
	where: string;
	name: string;
	kind: "key" | "container_name" | "hostname" | "alias";
	network: string;
};

// Every name a compose file's containers answer to in Docker's DNS on a
// network other projects' containers are on as well: the service's key
// (compose registers it as an alias on every network the service joins and
// has no setting to leave it out), its container_name, its hostname and its
// aliases on that network. Docker answers a name with every container that
// claims it, in turn and without regard to case, so one that takes another
// service's name is sent part of what is meant for that service. A shared
// network is an external one that is not the network of the service's own
// isolated deployment; the agent declares panara-cloud-network for a file
// that only uses it. A name with a "$" is a variable docker compose has yet
// to fill in: the resolved file is read again.
export const sharedNetworkNames = (
	spec: object,
	appName: string,
): SharedName[] => {
	const root = spec as Record<string, unknown>;
	const services = isRecord(root.services) ? root.services : {};
	const declared = isRecord(root.networks) ? root.networks : {};
	const isShared = (key: string) => {
		const network = declared[key];
		if (network === undefined) return key === NETWORK_NAME;
		return (
			isRecord(network) &&
			isTrue(network.external) &&
			String(network.name ?? key) !== appName
		);
	};
	const names: SharedName[] = [];
	for (const [key, service] of Object.entries(services)) {
		if (!isRecord(service)) continue;
		const at = `services.${key}`;
		const joined = Array.isArray(service.networks)
			? service.networks.map(String)
			: isRecord(service.networks)
				? Object.keys(service.networks)
				: [];
		const shared = joined.filter(isShared);
		const network = shared[0];
		if (network === undefined) continue;
		const found: [SharedName["kind"], string, unknown][] = [
			["key", at, key],
			["container_name", `${at}.container_name`, service.container_name],
			["hostname", `${at}.hostname`, service.hostname],
		];
		for (const name of shared) {
			const options = isRecord(service.networks)
				? service.networks[name]
				: undefined;
			if (!isRecord(options)) continue;
			for (const alias of asList(options.aliases)) {
				found.push(["alias", `${at}.networks.${name}.aliases`, alias]);
			}
		}
		for (const [kind, where, value] of found) {
			if (value === undefined || value === null) continue;
			const name = String(value).trim();
			if (name && !name.includes("$")) {
				names.push({ where, name, kind, network });
			}
		}
	}
	return names;
};

// What is wrong with a name the backend reports as taken
// (lib/sharedNames.ts).
export const takenNameProblem = ({
	name,
	kind,
	network,
}: Pick<SharedName, "name" | "kind" | "network">): string => {
	const remedy =
		kind === "key"
			? `rename the service, or keep it off ${network} by turning on "Isolated network" and not listing ${network} in its networks`
			: "use a name no other service has";
	return `the name "${name}" belongs to another service on this server, and ${network} is shared with other projects; ${remedy}`;
};

export const composePolicyProblems = (
	spec: object,
	scope: UntrustedScope,
	onPath?: (path: string) => void,
): string[] => {
	const problems: string[] = [];
	const owned = new Set(scope.ownedHosts.map((h) => h.toLowerCase()));
	const base = normalize(scope.base).replace(/\/+$/, "");
	const files = `${base}/files`;
	const fileMounts = new Set(
		(scope.fileMounts ?? []).map((path) => normalize(path)),
	);
	const appName = scope.appName;
	const root = spec as Record<string, unknown>;
	const services = isRecord(root.services) ? root.services : {};

	// Inside the service's directory, but never the directory itself or
	// files/ (which the agent writes as root); only exact file mounts there.
	const allowedPath = (path: string) =>
		path.startsWith(`${base}/`) &&
		path !== files &&
		(!path.startsWith(`${files}/`) || fileMounts.has(path));

	// The paths `value` stands for, one per `relativeTo` directory, when all
	// of them are allowed.
	const checkPath = (where: string, value: unknown): string[] | undefined => {
		if (typeof value !== "string" || !value) return;
		// `include` and `extends` read what they cannot fetch as a path, where
		// `..` climbs out of the folder.
		if (isUrl(value) && normalize(value).split("/")[0] !== "..") return;
		if (value.includes("$") || value.startsWith("~")) {
			problems.push(`${where}: host path "${value}" uses variables or ~`);
			return;
		}
		const resolved = scope.relativeTo.map((dir) => resolve(dir, value));
		for (const path of resolved) onPath?.(path);
		const escapes = resolved.some((path) => {
			if (!allowedPath(path)) return true;
			const real = scope.realPaths?.get(path);
			return real !== undefined && !allowedPath(real);
		});
		if (escapes) {
			problems.push(
				`${where}: host path "${value}" is outside the service's directory`,
			);
			return;
		}
		return resolved;
	};

	// What Docker mounts into a container: it mounts the same path again,
	// unchecked, every time the container starts.
	const mounted: {
		where: string;
		value: string;
		paths: string[];
		writable: boolean;
	}[] = [];
	const checkMount = (where: string, value: unknown, writable: boolean) => {
		const paths = checkPath(where, value);
		if (paths) mounted.push({ where, value: String(value), paths, writable });
	};

	const isHostPath = (source: string) =>
		source.includes("/") ||
		source.startsWith(".") ||
		source.startsWith("~") ||
		source.includes("$");

	for (const key of Object.keys(root)) {
		if (!TOP_LEVEL_KEYS.has(key) && !key.startsWith("x-")) {
			problems.push(`${key} (top-level)`);
		}
	}

	// A name with a dot could be a real outside address: a container that
	// answers to it on a shared network is sent what other containers mean
	// for that address. Which names another service holds is the backend's
	// to tell (lib/sharedNames.ts); the agent asks it once the file is
	// resolved.
	if (appName !== undefined) {
		const panel = new Set(
			(scope.panelNames ?? []).map((name) => name.trim().toLowerCase()),
		);
		for (const { where, name, network } of sharedNetworkNames(root, appName)) {
			const lower = name.toLowerCase();
			if (panel.has(lower) && !isReservedName(name)) {
				problems.push(
					`${where}: the name "${name}" is reserved for Panara Cloud`,
				);
			} else if (name.includes(".") && !owned.has(lower)) {
				problems.push(
					`${where}: the name "${name}" is a host name and not one of this service's domains; a container may not answer to it on ${network}, which other projects share. Use a name without a dot, or add it as a domain of this service`,
				);
			}
		}
	}

	for (const [name, service] of Object.entries(services)) {
		if (!isRecord(service)) continue;
		const at = `services.${name}`;
		for (const key of Object.keys(service)) {
			if (!SERVICE_KEYS.has(key) && !key.startsWith("x-")) {
				problems.push(`${at}.${key}`);
			}
		}
		// Every name a container answers to in Docker's DNS on the networks it
		// joins; the panel's own services are reached by theirs.
		const dnsNames: [string, unknown][] = [
			[at, name],
			[`${at}.container_name`, service.container_name],
			[`${at}.hostname`, service.hostname],
		];
		if (isRecord(service.networks)) {
			for (const [network, options] of Object.entries(service.networks)) {
				if (!isRecord(options)) continue;
				for (const alias of asList(options.aliases)) {
					dnsNames.push([`${at}.networks.${network}.aliases`, alias]);
				}
			}
		}
		for (const [where, value] of dnsNames) {
			if (typeof value === "string" && isReservedName(value)) {
				problems.push(
					`${where}: the name "${value.trim()}" is reserved for Panara Cloud`,
				);
			}
		}
		if (isTrue(service.privileged)) problems.push(`${at}.privileged`);
		for (const problem of loggingProblems(service.logging)) {
			problems.push(`${at}.logging: ${problem}`);
		}
		for (const hook of [
			...asList(service.post_start),
			...asList(service.pre_stop),
		]) {
			if (isRecord(hook) && isTrue(hook.privileged)) {
				problems.push(`${at} lifecycle hook privileged`);
			}
		}
		for (const key of NAMESPACE_KEYS) {
			const value = service[key];
			if (value === undefined || value === null) continue;
			if (!PRIVATE_NAMESPACE.test(String(value).trim())) {
				problems.push(`${at}.${key}: ${String(value)}`);
			}
		}
		for (const cap of asList(service.cap_add)) {
			const name = String(cap).toUpperCase().replace(/^CAP_/, "");
			if (!DEFAULT_CAPS.has(name)) problems.push(`${at}.cap_add: ${cap}`);
		}
		if (asList(service.devices).length) problems.push(`${at}.devices`);
		if (asList(service.device_cgroup_rules).length) {
			problems.push(`${at}.device_cgroup_rules`);
		}
		// The kernel's out-of-memory killer spares a negative score: with
		// -1000 a container that fills the memory is the last thing killed,
		// after every other project and the panel.
		const oomScore = service.oom_score_adj;
		if (
			oomScore !== undefined &&
			oomScore !== null &&
			!(Number(oomScore) >= 0)
		) {
			problems.push(
				`${at}.oom_score_adj: ${String(oomScore)} (below 0 shields the container from the host's out-of-memory killer)`,
			);
		}
		if (allowsRealTime(service.ulimits)) problems.push(`${at}.${REAL_TIME}`);
		for (const opt of asList(service.security_opt)) {
			if (!/^no-new-privileges([:=]true)?$/.test(String(opt))) {
				problems.push(`${at}.security_opt: ${opt}`);
			}
		}
		for (const from of asList(service.volumes_from)) {
			if (String(from).startsWith("container:")) {
				problems.push(`${at}.volumes_from: ${from}`);
			}
		}
		for (const volume of asList(service.volumes)) {
			if (typeof volume === "string") {
				const [source = "", , options = ""] = volume.split(":");
				if (volume.includes(":") && isHostPath(source)) {
					checkMount(
						`${at}.volumes`,
						source,
						!options.split(",").includes("ro"),
					);
				}
			} else if (isRecord(volume)) {
				const type = volume.type ?? "volume";
				if (type === "bind") {
					checkMount(`${at}.volumes`, volume.source, !isTrue(volume.read_only));
				} else if (type !== "volume" && type !== "tmpfs") {
					problems.push(`${at}.volumes: type ${String(type)}`);
				}
			}
		}
		for (const port of asList(service.ports)) {
			for (const published of publishedPorts(port)) {
				if (Number.isNaN(published)) {
					problems.push(`${at}.ports: unreadable published port`);
				} else if (RESERVED_PORTS.has(published)) {
					problems.push(`${at}.ports: ${published} is reserved for the panel`);
				}
			}
		}
		for (const envFile of asList(service.env_file)) {
			checkPath(`${at}.env_file`, isRecord(envFile) ? envFile.path : envFile);
		}
		for (const labelFile of asList(service.label_file)) {
			checkPath(`${at}.label_file`, labelFile);
		}
		const build = service.build;
		if (typeof build === "string") checkPath(`${at}.build`, build);
		else if (isRecord(build)) {
			checkPath(`${at}.build.context`, build.context);
			// Docker reads the Dockerfile from the host: a relative one from the
			// context, an absolute one even when the context is a repository
			// it fetches. A wrong path fails the build with the file's first
			// lines in the error.
			const dockerfile = build.dockerfile;
			if (typeof dockerfile === "string" && dockerfile) {
				const context =
					typeof build.context === "string" && build.context
						? build.context
						: ".";
				if (dockerfile.startsWith("/")) {
					checkPath(`${at}.build.dockerfile`, dockerfile);
				} else if (!isUrl(context)) {
					checkPath(
						`${at}.build.dockerfile`,
						normalize(`${context}/${dockerfile}`),
					);
				} else if (normalize(dockerfile).split("/")[0] === "..") {
					problems.push(
						`${at}.build.dockerfile: "${dockerfile}" leaves the repository the build fetches`,
					);
				}
			}
			for (const key of BUILD_DENIED) {
				if (
					build[key] !== undefined &&
					build[key] !== null &&
					!(key === "privileged" && !isTrue(build[key])) &&
					!(key === "network" && PRIVATE_NAMESPACE.test(String(build[key])))
				) {
					problems.push(`${at}.build.${key}`);
				}
			}
			if (allowsRealTime(build.ulimits)) {
				problems.push(`${at}.build.${REAL_TIME}`);
			}
			for (const key of ["cache_from", "cache_to"]) {
				for (const entry of asList(build[key])) {
					if (isLocalCache(entry)) {
						problems.push(
							`${at}.build.${key}: ${String(entry)} keeps the build cache in a folder on the host`,
						);
					}
				}
			}
			const extra = build.additional_contexts;
			for (const value of isRecord(extra)
				? Object.values(extra)
				: asList(extra).map((e) => String(e).split("=").slice(1).join("="))) {
				if (typeof value !== "string") continue;
				// Docker opens the folder as root, wherever on the host it is.
				if (value.startsWith("oci-layout://")) {
					problems.push(
						`${at}.build.additional_contexts: ${value} reads an image from a folder on the host`,
					);
				} else if (!value.startsWith("docker-image://")) {
					checkPath(`${at}.build.additional_contexts`, value);
				}
			}
		}
		if (isRecord(service.extends)) {
			checkPath(`${at}.extends.file`, service.extends.file);
		}
		const deploy = isRecord(service.deploy) ? service.deploy : {};
		// The other spelling of `devices` and `gpus`: Docker hands the
		// container the host devices a driver (nvidia, cdi) selects.
		const resources = isRecord(deploy.resources) ? deploy.resources : {};
		const reservations = isRecord(resources.reservations)
			? resources.reservations
			: {};
		if (asList(reservations.devices).length) {
			problems.push(`${at}.deploy.resources.reservations.devices`);
		}
		for (const [key, value] of [
			...labelEntries(service.labels),
			...labelEntries(deploy.labels),
		]) {
			// Docker sets these itself; agent lookups trust them.
			if (/^com\.docker\./i.test(key.trim())) {
				problems.push(`${at}.labels ${key} is set by Docker`);
				continue;
			}
			const problem = traefikLabelProblem(key, value, owned);
			if (problem) problems.push(`${at}.labels ${key} ${problem}`);
		}
	}

	for (const section of ["configs", "secrets"] as const) {
		const entries = root[section];
		if (!isRecord(entries)) continue;
		for (const [name, entry] of Object.entries(entries)) {
			if (!isRecord(entry)) continue;
			checkMount(`${section}.${name}.file`, entry.file, false);
			if (isTrue(entry.external)) problems.push(`${section}.${name}.external`);
		}
	}
	// A container that can write to a folder can replace anything in it with
	// a symlink to a host folder, and Docker follows it the next time a
	// container mounting that path starts.
	for (const inner of mounted) {
		const outer = mounted.find(
			(mount) =>
				mount.writable &&
				mount.paths.some((path, i) => inner.paths[i]?.startsWith(`${path}/`)),
		);
		if (outer) {
			problems.push(
				`${inner.where}: host path "${inner.value}" is inside "${outer.value}", which ${outer.where} lets a container write to; move it out of that folder or mount that folder read-only`,
			);
		}
	}
	const ownName = (name: string) =>
		!isReservedName(name) &&
		(appName === undefined ||
			name === appName ||
			name.startsWith(`${appName}_`));
	const volumes = root.volumes;
	if (isRecord(volumes)) {
		for (const [name, volume] of Object.entries(volumes)) {
			if (!isRecord(volume)) continue;
			if (isTrue(volume.external)) {
				problems.push(`volumes.${name}: external volumes`);
			}
			if (typeof volume.name === "string" && !ownName(volume.name)) {
				problems.push(
					`volumes.${name}: name "${volume.name}" belongs to another service`,
				);
			}
			if (volume.driver !== undefined && volume.driver !== "local") {
				problems.push(`volumes.${name}.driver: ${String(volume.driver)}`);
			}
			if (!isRecord(volume.driver_opts)) continue;
			const opts = volume.driver_opts;
			const device = String(opts.device ?? "");
			if (
				/\bbind\b/.test(String(opts.o ?? "")) ||
				String(opts.type ?? "") === "none" ||
				device.startsWith("/") ||
				device.startsWith(".")
			) {
				problems.push(`volumes.${name}.driver_opts binds a host path`);
			}
			// The local driver hands `type` and `o` to mount(2) as root in the
			// host's namespaces: an overlay takes host folders in its options,
			// and proc, sysfs or cgroup2 are the host's own.
			const type = opts.type;
			if (
				type !== undefined &&
				type !== null &&
				String(type) !== "none" &&
				!VOLUME_TYPES.has(String(type))
			) {
				problems.push(
					`volumes.${name}.driver_opts.type: ${String(type)} (only nfs, nfs4 and tmpfs volumes are available here)`,
				);
			}
		}
	}
	const networks = root.networks;
	const attached = new Set(scope.attachedNetworks ?? []);
	if (isRecord(networks)) {
		for (const [name, network] of Object.entries(networks)) {
			if (!isRecord(network)) continue;
			if (!isTrue(network.external)) {
				// Compose joins a network that already has the name it is given,
				// so a name that is not the service's own reaches another
				// project's network or one of Docker's.
				const given = network.name;
				if (given !== undefined && given !== null && !ownName(String(given))) {
					problems.push(
						`networks.${name}: name "${String(given)}" is not this service's own network; remove the name${appName === undefined ? "" : ` or start it with "${appName}_"`}`,
					);
				}
				continue;
			}
			const target = String(network.name ?? name);
			if (
				target !== NETWORK_NAME &&
				target !== appName &&
				!attached.has(target)
			) {
				problems.push(`networks.${name}: external network "${target}"`);
			}
		}
	}
	for (const include of asList(root.include)) {
		if (typeof include === "string") checkPath("include", include);
		else if (isRecord(include)) {
			for (const path of asList(include.path)) checkPath("include", path);
			for (const path of asList(include.env_file)) checkPath("include", path);
			checkPath("include.project_directory", include.project_directory);
		}
	}
	return problems;
};

// A compose file's use of the panel's own volumes (PANEL_VOLUMES), refused
// for every deploy, trusted or not: a top-level volume with one of their
// names (external or not, compose would reuse it), or volumes_from a panel
// container. Merge keys must already be resolved.
export const panelVolumeProblems = (spec: object): string[] => {
	const root = spec as Record<string, unknown>;
	const problems: string[] = [];
	if (isRecord(root.volumes)) {
		for (const [key, volume] of Object.entries(root.volumes)) {
			const external = isRecord(volume) && isTrue(volume.external);
			const name =
				isRecord(volume) && typeof volume.name === "string"
					? volume.name
					: external
						? key
						: undefined;
			if (name !== undefined && PANEL_VOLUMES.has(name.trim())) {
				problems.push(`volumes.${key}: ${name.trim()} holds the panel itself`);
			}
		}
	}
	if (isRecord(root.services)) {
		for (const [name, service] of Object.entries(root.services)) {
			if (!isRecord(service)) continue;
			for (const from of asList(service.volumes_from)) {
				const container = String(from).replace(/^container:/, "");
				if (isReservedName(container.split(":")[0] ?? "")) {
					problems.push(`services.${name}.volumes_from: ${String(from)}`);
				}
			}
		}
	}
	return problems;
};

export const ADMIN_ONLY =
	"is only available to the instance administrator on the panel's organization";

// The subcommands an untrusted custom command may run, each with the only
// flags it may take. Left out on purpose: flags that read or write a host
// file or reach outside the project (config -o/--output, build --ssh,
// --builder and --push, up --watch), docker compose's own flags (--file,
// --project-name, --env-file), which it also reads after the subcommand,
// and the short -f, which is --file as well as --follow and --force.
const SUBCOMMAND_FLAGS = new Map(
	Object.entries({
		build:
			"--build-arg --check --memory -m --no-cache --pull --quiet -q --with-dependencies",
		config:
			"--environment --format --hash --images --lock-image-digests --models --networks --no-consistency --no-env-resolution --no-interpolate --no-normalize --no-path-resolution --profiles --quiet -q --resolve-image-digests --services --variables --volumes",
		create:
			"--build --force-recreate --no-build --no-recreate --pull --quiet-pull --remove-orphans --scale --yes -y",
		down: "--remove-orphans --rmi --timeout -t --volumes",
		kill: "--remove-orphans --signal -s",
		logs: "--follow --index --no-color --no-log-prefix --since --tail -n --timestamps -t --until",
		pause: "",
		ps: "--all -a --filter --format --no-trunc --orphans --quiet -q --services --status",
		pull: "--ignore-buildable --ignore-pull-failures --include-deps --policy --quiet -q",
		restart: "--no-deps --timeout -t",
		rm: "--force --stop -s --volumes",
		start: "--wait --wait-timeout",
		stop: "--timeout -t",
		unpause: "",
		up: "--abort-on-container-exit --abort-on-container-failure --always-recreate-deps --attach --attach-dependencies --build --detach -d --exit-code-from --force-recreate --menu --no-attach --no-build --no-color --no-deps --no-log-prefix --no-recreate --no-start --pull --quiet-build --quiet-pull --remove-orphans --renew-anon-volumes -V --scale --timeout -t --timestamps --wait --wait-timeout --yes -y",
	}).map(([name, list]) => [name, new Set(list.split(" ").filter(Boolean))]),
);
const VALUED_FLAGS = new Set([
	"-p",
	"--project-name",
	"-f",
	"--file",
	"--env-file",
	"--profile",
	"--ansi",
	"--parallel",
	"--progress",
	"-c",
	"--compose-file",
]);
const HOST_FLAGS =
	/^(-v|--volume|--privileged|--cap-add|--device|--security-opt|--pid|--ipc|--network|--project-directory|--mount)(=|$)/;
// Words bash hands to docker exactly as written. The command is run by
// bash, so a quote, wildcard, ~ or # would make the words docker receives
// differ from the ones checked here.
const PLAIN_WORD = /^[A-Za-z0-9_.,:=/@+-]+$/;

const commandParts = (command: string) =>
	command
		.split("&&")
		.map((part, index) =>
			(index === 0
				? part
				: part.trim().replace(/^(docker\s+compose|docker-compose)\b/, "compose")
			)
				.trim()
				.split(/\s+/),
		);

// Custom commands (already through sanitizeCommand, without the leading
// `docker`) may only run `docker compose` (or `docker stack deploy` for
// stacks) on the service's own files.
export const commandPolicyProblem = (command: string): string | null => {
	for (const tokens of commandParts(command)) {
		const [tool, ...args] = tokens;
		const stack = tool === "stack" && args[0] === "deploy";
		if (tool !== "compose" && !stack) {
			return `Only "docker compose" commands are allowed; "docker ${tool}" ${ADMIN_ONLY}`;
		}
		for (const arg of args) {
			if (HOST_FLAGS.test(arg)) {
				return `The compose command flag ${arg} ${ADMIN_ONLY}`;
			}
			if (!PLAIN_WORD.test(arg)) {
				return `The compose command may only contain letters, digits and _ . , : = / @ + - (got ${arg}). Remove quotes, wildcards and other special characters.`;
			}
			if (
				arg
					.split("=")
					.some(
						(value) => value.startsWith("/") || value.split("/").includes(".."),
					)
			) {
				return `The compose command may only use paths inside the service's directory (got ${arg})`;
			}
		}
		if (stack) continue;
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] ?? "";
			if (arg.startsWith("-")) {
				if (VALUED_FLAGS.has(arg)) i++;
				continue;
			}
			const allowed = SUBCOMMAND_FLAGS.get(arg);
			if (!allowed) {
				return `"docker compose ${arg}" is not allowed in a custom command; use one of ${[...SUBCOMMAND_FLAGS.keys()].join(", ")}`;
			}
			// Everything after the subcommand that is not a flag is a flag's value
			// or a service name: a plain word, checked above. A short flag must
			// stand alone, so `-o<path>` is not read as an allowed `-o`.
			for (const rest of args.slice(i + 1)) {
				if (!rest.startsWith("-")) continue;
				const name = rest.startsWith("--") ? (rest.split("=")[0] ?? "") : rest;
				if (!allowed.has(name)) {
					return `"docker compose ${arg}" does not accept ${name} in a custom command. ${
						allowed.size
							? `Use only these flags, each written on its own: ${[...allowed].join(", ")}.`
							: "Remove its flags."
					}`;
				}
			}
			break;
		}
	}
	return null;
};

export const GLOBAL_VALUED = new Set([
	"--profile",
	"--ansi",
	"--progress",
	"--parallel",
]);
export const GLOBAL_SWITCHES = new Set(["--dry-run", "--compatibility"]);

// Everything an untrusted deploy refuses of a custom command: the policy,
// then what binding it to the service's own project and file refuses
// (bindCommandToProject in the agent). The backend gives the same answer
// when the command is saved.
export const untrustedCommandProblem = (command: string): string | null => {
	const problem = commandPolicyProblem(command);
	if (problem) return problem;
	for (const [tool, ...args] of commandParts(command)) {
		if (tool !== "compose") {
			return `Custom "docker ${tool}" commands ${ADMIN_ONLY}`;
		}
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] ?? "";
			if (!arg.startsWith("-")) break;
			const name = arg.split("=")[0] ?? "";
			if (GLOBAL_SWITCHES.has(arg)) continue;
			if (!GLOBAL_VALUED.has(name)) {
				return `The compose command flag ${name} ${ADMIN_ONLY}`;
			}
			if (!arg.includes("=")) i++;
		}
	}
	return null;
};

export const STACK_COMMAND_REFUSED =
	"Custom stack commands are only available to the instance administrator on the panel's organization";
