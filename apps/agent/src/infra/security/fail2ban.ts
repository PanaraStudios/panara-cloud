import type { Host } from "../../host/types";
import { quote } from "../../lib/shell";
import {
	type Block,
	type CaseArm,
	caseOf,
	FIND_SSHD,
	fail,
	firstOf,
	forEach,
	hasCommand,
	ifThen,
	OS_ID,
	script,
	section,
} from "../script";
import { keyValues, runScript, splitSections } from "../shell";
import {
	columns,
	installedAndActive,
	isIp,
	MANAGED_HEADER,
	refuseUnless,
	toInt,
	writeFileStep,
} from "./common";

export const FAIL2BAN_MANUAL_JAIL = "panara-cloud-manual";

const FAIL2BAN_FILES = {
	jail: "/etc/fail2ban/jail.d/panara-cloud.local",
	daemon: "/etc/fail2ban/fail2ban.d/panara-cloud.local",
	journalBackend: "/etc/fail2ban/jail.d/panara-cloud-backend.local",
};

type IniSection = {
	name: string;
	note?: string;
	entries: Record<string, string | number>;
};

const managedIni = (sections: IniSection[]) =>
	`${MANAGED_HEADER}\n${sections
		.map(({ name, note, entries }) =>
			[
				note && `# ${note}`,
				`[${name}]`,
				...Object.entries(entries).map(([key, value]) =>
					value === "" ? `${key} =` : `${key} = ${value}`,
				),
				"",
			]
				.filter((line) => line !== undefined)
				.join("\n"),
		)
		.join("\n")}`;

export const DEFAULT_FAIL2BAN_CONFIG = {
	bantime: 3600,
	findtime: 600,
	maxretry: 5,
	ignoreip: [] as string[],
};

export type Fail2banConfig = typeof DEFAULT_FAIL2BAN_CONFIG;

const ALWAYS_IGNORED = ["127.0.0.1/8", "::1"];
const TIMING_KEYS = ["bantime", "findtime", "maxretry"] as const;

// Reads back the [DEFAULT] section configureFail2ban wrote; null when the
// file isn't there, i.e. Panara Cloud doesn't manage this fail2ban.
const readJailConfig = (text: string[]): Fail2banConfig | null => {
	if (text.length === 0) return null;
	const found: Partial<Fail2banConfig> = {};
	let inDefaults = false;
	for (const line of text) {
		const header = /^\s*\[(.+)\]\s*$/.exec(line);
		if (header) {
			inDefaults = header[1] === "DEFAULT";
			continue;
		}
		if (!inDefaults) continue;
		const [key = "", value = ""] = columns(line, 2, "=").map((part) =>
			part.trim(),
		);
		const timing = TIMING_KEYS.find((name) => name === key);
		if (timing) {
			const number = Number.parseInt(value, 10);
			if (!Number.isNaN(number)) found[timing] = number;
		} else if (key === "ignoreip") {
			found.ignoreip = value
				.split(/\s+/)
				.filter((entry) => entry && !ALWAYS_IGNORED.includes(entry));
		}
	}
	return { ...DEFAULT_FAIL2BAN_CONFIG, ...found };
};

// A ban as the jail's plain list shows it, without times.
const listedBan = (jail: string, ip: string) => ({
	ip,
	jail,
	bannedAt: null as string | null,
	expiresAt: null as string | null,
	permanent: false,
});

type Ban = ReturnType<typeof listedBan>;

// `<ip> <banned at> + <seconds> = <expires at>`, from `banip --with-time`.
const BAN_WITH_TIME =
	/^(\S+)\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \+ (-?\d+) = (.+)$/;

const timedBan = (jail: string, text: string): Ban | null => {
	const [, ip, bannedAt, seconds, expiresAt] = BAN_WITH_TIME.exec(text) ?? [];
	if (!ip) return null;
	const permanent = seconds === "-1";
	return {
		...listedBan(jail, ip),
		bannedAt: bannedAt ?? null,
		expiresAt: permanent ? null : (expiresAt?.trim() ?? null),
		permanent,
	};
};

// Variables the status script reads per jail, in the order it prints them.
const JAIL_FIELDS = [
	["failed", "Currently failed"],
	["total", "Total banned"],
	["banned", "Banned IP list"],
] as const;

const valueAfter = (label: string) => `sed -n 's/.*${label}:[[:space:]]*//p'`;

const whenActive = (body: Block) => ifThen('[ "$active" = true ]', body);
const eachJail = (body: Block) => forEach("jail", "$jails", body);

const fail2banStatusScript = script([
	`installed=false; ${hasCommand("fail2ban-client")} && installed=true`,
	"active=false; $SUDO systemctl is-active --quiet fail2ban 2>/dev/null && active=true",
	section("status"),
	...["installed", "active"].map((name) => `echo "${name}=$${name}"`),
	section("jails"),
	...whenActive([
		`jails=$($SUDO fail2ban-client status 2>/dev/null | ${valueAfter("Jail list")} | tr -d ' ' | tr ',' ' ')`,
		...eachJail([
			'out=$($SUDO fail2ban-client status "$jail" 2>/dev/null)',
			...JAIL_FIELDS.map(
				([name, label]) => `${name}=$(echo "$out" | ${valueAfter(label)})`,
			),
			`echo "${["$jail", ...JAIL_FIELDS.map(([name]) => `$${name}`)].join("|")}"`,
		]),
	]),
	section("bans"),
	...whenActive(
		eachJail([
			'$SUDO fail2ban-client get "$jail" banip --with-time 2>/dev/null | while IFS= read -r line; do',
			['[ -n "$line" ] && echo "$jail|$line"'],
			"done",
		]),
	),
	section("config"),
	`if [ -f ${FAIL2BAN_FILES.jail} ]; then $SUDO cat ${FAIL2BAN_FILES.jail}; fi`,
]);

export const getFail2banStatus = async (host: Host, panelIps: string[]) => {
	const sections = splitSections(await runScript(host, fail2banStatusScript));
	const status = keyValues(sections.status);
	// Keyed by jail and IP: the plain list from `status` comes first and the
	// timed entries replace it where fail2ban (0.11+) can give them.
	const bans = new Map<string, Ban>();
	const jails = (sections.jails ?? []).map((row) => {
		const [name = "", failed, total, banned = ""] = row.split("|");
		const ips = banned.split(/\s+/).filter(Boolean);
		for (const ip of ips) bans.set(`${name}|${ip}`, listedBan(name, ip));
		return {
			name,
			currentlyFailed: toInt(failed),
			currentlyBanned: ips.length,
			totalBanned: toInt(total),
		};
	});
	for (const row of sections.bans ?? []) {
		const [jail = "", text = ""] = columns(row, 2);
		const ban = timedBan(jail, text);
		if (ban) bans.set(`${jail}|${ban.ip}`, ban);
	}
	const managed = readJailConfig(sections.config ?? []);
	return {
		...installedAndActive(status),
		managedByPanaraCloud: managed !== null,
		config: managed ?? DEFAULT_FAIL2BAN_CONFIG,
		jails,
		bans: [...bans.values()].slice(0, 2000),
		panelIps,
	};
};

const FAIL2BAN_INSTALL: CaseArm[] = [
	[
		["ubuntu", "debian", "raspbian", "pop", "linuxmint", "zorin"],
		[
			"export DEBIAN_FRONTEND=noninteractive",
			"$SUDO apt-get update -y >/dev/null",
			"$SUDO apt-get install -y fail2ban python3-systemd >/dev/null",
		],
	],
	[
		["centos", "fedora", "rhel", "ol", "rocky", "almalinux", "amzn"],
		[
			"$SUDO dnf install -y epel-release >/dev/null 2>&1 || true",
			"$SUDO dnf install -y fail2ban >/dev/null",
		],
	],
	[
		["arch", "archarm"],
		["$SUDO pacman -Sy --noconfirm --needed fail2ban >/dev/null"],
	],
	[
		["sles", "opensuse-leap", "opensuse-tumbleweed"],
		["$SUDO zypper install -y fail2ban >/dev/null"],
	],
	[["*"], fail("Fail2ban installation is not supported on $OS_TYPE")],
];

// Ban actions by firewall tool, most preferred first.
const BAN_ACTIONS = [
	{ tool: "nft", ports: "nftables", allPorts: "nftables[type=allports]" },
	{
		tool: "iptables",
		ports: "iptables-multiport",
		allPorts: "iptables-allports",
	},
];

// Values only the server knows, filled into the jail file as it is written.
// ALLPORTS goes before the placeholder it starts with.
const JAIL_PLACEHOLDERS = [
	["__SSH_PORT__", "${SSH_PORT:-22}"],
	["__BANACTION_ALLPORTS__", "$BANACTION_ALLPORTS"],
	["__BANACTION__", "$BANACTION"],
] as const;

const jailFile = (config: Fail2banConfig, panelIps: string[]) =>
	managedIni([
		{
			name: "DEFAULT",
			entries: {
				...Object.fromEntries(
					TIMING_KEYS.map((key) => [key, Math.trunc(config[key])]),
				),
				ignoreip: [
					...ALWAYS_IGNORED,
					...new Set([...panelIps, ...config.ignoreip]),
				].join(" "),
				banaction: "__BANACTION__",
				banaction_allports: "__BANACTION_ALLPORTS__",
			},
		},
		{ name: "sshd", entries: { enabled: "true", port: "__SSH_PORT__" } },
		{
			name: FAIL2BAN_MANUAL_JAIL,
			note: "Holds IPs banned by hand from Panara Cloud: never matches logs, bans on every port until unbanned",
			entries: {
				enabled: "true",
				filter: "",
				backend: "polling",
				logpath: "/dev/null",
				banaction: "%(banaction_allports)s",
				bantime: -1,
			},
		},
	]);

// fail2ban purges bans older than a day from its database by default, which
// would forget the permanent ones on the next restart.
const DAEMON_FILE = managedIni([
	{ name: "Definition", entries: { dbpurgeage: "3650d" } },
]);

export const configureFail2ban = async (
	host: Host,
	config: Fail2banConfig,
	panelIps: string[],
	onOutput?: (text: string) => void,
) => {
	const fillPlaceholders = `sed ${JAIL_PLACEHOLDERS.map(
		([name, value]) => `-e "s/${name}/${value}/"`,
	).join(" ")}`;
	const body = script([
		"set -e",
		...ifThen(`! ${hasCommand("fail2ban-client")}`, [
			OS_ID,
			...caseOf("$OS_TYPE", FAIL2BAN_INSTALL),
		]),
		FIND_SSHD,
		`SSH_PORT=$($SUDO "$SSHD" -T 2>/dev/null | awk '/^port /{print $2; exit}')`,
		"# Distro defaults can point at a firewall tool that isn't installed, which makes bans fail silently",
		...firstOf(
			BAN_ACTIONS.map(({ tool, ports, allPorts }) => [
				hasCommand(tool),
				[`BANACTION="${ports}"; BANACTION_ALLPORTS="${allPorts}"`],
			]),
			fail(
				"Neither nftables nor iptables is installed, Fail2ban can't block IPs",
			),
		),
		"$SUDO mkdir -p /etc/fail2ban/jail.d /etc/fail2ban/fail2ban.d",
		writeFileStep(
			jailFile(config, panelIps),
			FAIL2BAN_FILES.jail,
			fillPlaceholders,
		),
		writeFileStep(DAEMON_FILE, FAIL2BAN_FILES.daemon),
		"# Distros without auth.log/secure (e.g. Debian 12) only log sshd to the journal",
		...ifThen(
			"[ ! -f /var/log/auth.log ] && [ ! -f /var/log/secure ]",
			[
				`printf '[sshd]\\nbackend = systemd\\n' | $SUDO tee ${FAIL2BAN_FILES.journalBackend} >/dev/null`,
			],
			[`$SUDO rm -f ${FAIL2BAN_FILES.journalBackend}`],
		),
		"$SUDO systemctl enable fail2ban >/dev/null 2>&1 || true",
		"$SUDO systemctl restart fail2ban",
	]);
	await runScript(host, body, { onOutput });
};

export const setFail2banEnabled = (host: Host, enabled: boolean) =>
	runScript(
		host,
		`$SUDO systemctl ${enabled ? "enable" : "disable"} --now fail2ban`,
	);

export const unbanIp = async (host: Host, jail: string, ip: string) => {
	refuseUnless(
		/^[\w.-]+$/.test(jail) && isIp(ip),
		"Invalid jail or IP address",
	);
	return runScript(
		host,
		`$SUDO fail2ban-client set ${quote(jail)} unbanip ${quote(ip)}`,
	);
};

export const banIp = async (host: Host, ip: string, panelIps: string[]) => {
	refuseUnless(isIp(ip), "Invalid IP address");
	refuseUnless(
		!panelIps.includes(ip),
		"This is the IP of the Panara Cloud panel. Banning it would cut Panara Cloud off from the server",
	);
	const jail = FAIL2BAN_MANUAL_JAIL;
	await runScript(
		host,
		script([
			...ifThen(
				`! $SUDO fail2ban-client status ${jail} >/dev/null 2>&1`,
				fail(
					"Save the Fail2ban configuration from Panara Cloud before banning IPs manually",
				),
			),
			`$SUDO fail2ban-client set ${jail} banip ${quote(ip)} >/dev/null`,
		]),
	);
};
