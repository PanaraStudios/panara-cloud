import type { Host } from "../host/types";
import {
	BASE_PATH,
	NETWORK_NAME,
	paths,
	TRAEFIK_CONTAINER,
} from "../lib/constants";
import { quote } from "../lib/shell";
import {
	installBuildpacks,
	installDocker,
	installNixpacks,
	installRailpack,
	installRClone,
	installUtilities,
	reportDockerVersion,
	setupPermissions,
} from "./installers";
import { fail, firstOf, forEach, ifThen, OS_ID, script } from "./script";
import { runScript } from "./shell";
import { swarmFirewallSetup } from "./swarmFirewall";
import { traefikBootSetupOrWarn } from "./traefik/bootUnit";

export const DOCKER_VERSION = "28.5.0";

export type SetupOptions = {
	serverType: "deploy" | "build";
	// Address Swarm advertises; used when it is bound on the host, otherwise
	// the host's public IP is detected.
	advertiseAddr?: string | null;
	// Leave Swarm's ports open to the internet (PANARA_CLOUD_SWARM_PUBLIC=1).
	swarmPublic?: boolean;
};

const validatePorts = script(
	[80, 443].flatMap((port) =>
		ifThen(`ss -tulnp | grep ':${port} ' >/dev/null`, [
			`echo "Something is already running on port ${port}" >&2`,
		]),
	),
);

const IP_ECHO_SERVICES =
	"https://ifconfig.io https://icanhazip.com https://ipecho.net/plain";

const askPublicIp = (family: 4 | 6) =>
	forEach("service", IP_ECHO_SERVICES, [
		`ip=$(curl -${family}s --connect-timeout 5 "$service" 2>/dev/null)`,
		'[ -n "$ip" ] && break',
	]);

// Swarm only advertises an address the host has bound, so the configured one
// is used when it is local and a NAT'd host falls back to its public IP.
const setupSwarm = script(
	ifThen(
		"$SUDO_CMD docker info 2>/dev/null | grep -q 'Swarm: active'",
		['echo "Already part of a Docker Swarm ✅"'],
		[
			"get_ip() {",
			[
				'local ip=""',
				...ifThen(
					`[ -n "$ADVERTISE_ADDR" ] && ip -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -qx "$ADVERTISE_ADDR"`,
					['echo "$ADVERTISE_ADDR"', "return"],
				),
				...askPublicIp(4),
				...ifThen('[ -z "$ip" ]', askPublicIp(6)),
				...ifThen(
					'[ -z "$ip" ]',
					fail(
						"Error: Could not determine server IP address automatically (neither IPv4 nor IPv6).",
					),
				),
				'echo "$ip"',
			],
			"}",
			"advertise_addr=$(get_ip)",
			'echo "Advertise address: $advertise_addr"',
			'$SUDO_CMD docker swarm init --advertise-addr "$advertise_addr"',
			'echo "Swarm initialized ✅"',
		],
	),
);

// `<node state> <is manager>` from docker info.
const SWARM_STATE = "{{.Swarm.LocalNodeState}} {{.Swarm.ControlAvailable}}";

// A worker can't create the overlay network; its manager owns it.
const setupNetwork = script(
	firstOf(
		[
			[
				`$SUDO_CMD docker network ls --format '{{.Name}}' | grep -qx '${NETWORK_NAME}'`,
				[`echo "Network ${NETWORK_NAME} already exists ✅"`],
			],
			[
				`[ "$($SUDO_CMD docker info --format '${SWARM_STATE}' 2>/dev/null)" = "active false" ]`,
				[
					`echo "Swarm worker: ${NETWORK_NAME} is managed by the Swarm manager ✅"`,
				],
			],
		],
		ifThen(
			`$SUDO_CMD docker network create --driver overlay --attachable ${NETWORK_NAME}`,
			['echo "Network created ✅"'],
			fail(`Failed to create ${NETWORK_NAME} ❌`),
		),
	),
);

const setupDirectories = () => {
	const dirs = Object.values(paths)
		.map((dir) => quote(dir))
		.join(" ");
	return `
$SUDO_CMD mkdir -p ${dirs}
echo "Directories under ${BASE_PATH} ready ✅"
$SUDO_CMD chmod 700 ${quote(paths.ssh)}
if [ -n "$SUDO_CMD" ]; then
	$SUDO_CMD chown -R $CURRENT_USER:$CURRENT_USER ${BASE_PATH}
fi
`;
};

// Names that /etc/os-release gives derivatives, and the distro they install as.
const OS_ALIASES: [string, string[]][] = [
	["arch", ["manjaro", "manjaro-arm"]],
	["fedora", ["fedora-asahi-remix"]],
	["ubuntu", ["pop", "linuxmint", "zorin"]],
];

const SUPPORTED_OS = [
	"arch",
	"archarm",
	"ubuntu",
	"debian",
	"raspbian",
	"centos",
	"fedora",
	"rhel",
	"ol",
	"rocky",
	"sles",
	"opensuse-leap",
	"opensuse-tumbleweed",
	"almalinux",
	"opencloudos",
	"amzn",
	"alpine",
];

const osRelease = (field: string) =>
	`$(grep -w "${field}" /etc/os-release | cut -d "=" -f 2 | tr -d '"')`;

// $SUDO_CMD is empty for root; anyone else needs sudo without a password.
const PRIVILEGES = firstOf(
	[
		['[ "$(id -u)" -eq 0 ]', ['SUDO_CMD=""', 'echo "Running as root"']],
		[
			"sudo -n true 2>/dev/null",
			[
				'SUDO_CMD="sudo"',
				'echo "Running as $CURRENT_USER with sudo privileges"',
			],
		],
	],
	[
		'echo "Error: Non-root user requires passwordless sudo access. ❌"',
		`echo "Configure with: echo '$CURRENT_USER ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/$CURRENT_USER"`,
		"exit 1",
	],
);

const RULE = "---------------------------------------------";

const banner = (rows: [string, string][]) =>
	rows.map(([label, value]) => `echo "| ${label.padEnd(18)}| ${value}"`);

type Step = [title: string, body: string, deployOnly?: "deploy only"];

const steps = (options: SetupOptions): Step[] => [
	["Validating ports", validatePorts, "deploy only"],
	["Installing RClone", installRClone, "deploy only"],
	["Installing Docker", installDocker],
	["Setting up Docker Swarm", setupSwarm, "deploy only"],
	[
		"Restricting Docker Swarm ports",
		swarmFirewallSetup(options.swarmPublic ?? false),
		"deploy only",
	],
	["Setting up Network", setupNetwork, "deploy only"],
	["Starting Traefik at boot", traefikBootSetupOrWarn(), "deploy only"],
	["Setting up Directories", setupDirectories()],
	["Installing Nixpacks", installNixpacks],
	["Installing Buildpacks", installBuildpacks],
	["Installing Railpack", installRailpack],
	["Configuring permissions", setupPermissions],
];

// Prepares a server for Panara Cloud. Traefik itself is left out: the agent
// sets it up afterwards with the code that also updates it (setupTraefik).
export const setupScript = (options: SetupOptions): string => {
	const build = options.serverType === "build";
	const chosen = steps(options).filter(([, , only]) => !build || !only);
	return script([
		"set -e",
		`DOCKER_VERSION=${DOCKER_VERSION}`,
		`ADVERTISE_ADDR=${quote(options.advertiseAddr ?? "")}`,
		OS_ID,
		"SYS_ARCH=$(uname -m)",
		"CURRENT_USER=$(id -un)",
		"",
		'echo "Installing requirements for: OS: $OS_TYPE"',
		"",
		...PRIVILEGES,
		"",
		'case "$OS_TYPE" in',
		...OS_ALIASES.map(
			([distro, names]) => `${names.join(" | ")}) OS_TYPE="${distro}" ;;`,
		),
		"esac",
		"",
		...ifThen(
			'[ "$OS_TYPE" = "arch" ] || [ "$OS_TYPE" = "archarm" ]',
			['OS_VERSION="rolling"'],
			[`OS_VERSION=${osRelease("VERSION_ID")}`],
		),
		"",
		"# Ubuntu 26.04's docker-ce repo has no 28.5.0; 29.4.2 is the newest version",
		"# published there for every architecture.",
		...ifThen('[ "$OS_TYPE" = "ubuntu" ] && [ "$OS_VERSION" = "26.04" ]', [
			"DOCKER_VERSION=29.4.2",
		]),
		"",
		...ifThen("[ \"$OS_TYPE\" = 'amzn' ]", [
			"$SUDO_CMD dnf install -y findutils >/dev/null",
		]),
		"",
		'case "$OS_TYPE" in',
		`${SUPPORTED_OS.join(" | ")}) ;;`,
		"*)",
		[
			'echo "This script only supports Debian, Redhat, Arch Linux, Alpine Linux, or SLES based operating systems for now."',
			"exit 1",
			";;",
		],
		"esac",
		"",
		reportDockerVersion,
		`echo -e "${RULE}"`,
		...banner([
			["CPU Architecture", "$SYS_ARCH"],
			["Operating System", "$OS_TYPE $OS_VERSION"],
			["Docker", "$DOCKER_VERSION_REPORT"],
		]),
		build ? banner([["Server Type", "Build Server"]]).join("") : "",
		`echo -e "${RULE}\\n"`,
		"",
		"command_exists() {",
		['command -v "$@" > /dev/null 2>&1'],
		"}",
		"",
		'echo -e "1. Installing required packages (curl, wget, git, jq, openssl)."',
		installUtilities,
		...chosen.flatMap(([title, body], index) => [
			`echo -e "${index + 2}. ${title}."`,
			body,
		]),
	]);
};

export const runSetupScript = (
	host: Host,
	options: SetupOptions,
	onOutput: (text: string) => void,
	signal?: AbortSignal,
) => host.run(setupScript(options), { onOutput, signal });

export type SwarmRole = "manager" | "worker" | "inactive";

export const swarmRole = async (host: Host): Promise<SwarmRole> => {
	const format = quote(SWARM_STATE);
	const result = await host.exec(
		`docker info --format ${format} 2>/dev/null || sudo -n docker info --format ${format}`,
	);
	const [state, control] = result.output.trim().split(/\s+/);
	if (state !== "active") return "inactive";
	return control === "true" ? "manager" : "worker";
};

const versionCheck = (name: string, command: string) => `
if command_exists ${name}; then
	version=$(${command} 2>/dev/null)
	if [ -n "$version" ]; then echo "${name}=$version"; else echo "${name}="; fi
else
	echo "${name}="
fi
`;

// Server validation, as key=value lines.
export const validateScript = `
command_exists() { command -v "$@" > /dev/null 2>&1; }
${versionCheck("docker", "docker --version | awk '{print $3}' | sed 's/,//'")}
${versionCheck("rclone", "rclone --version | head -n 1 | awk '{print $2}' | sed 's/^v//'")}
${versionCheck("nixpacks", "nixpacks --version | awk '{print $2}'")}
${versionCheck("railpack", "railpack --version | awk '{print $3}'")}
${versionCheck("pack", "pack --version | awk '{print $1}'")}
image=$(docker container inspect ${TRAEFIK_CONTAINER} --format '{{.Config.Image}}' 2>/dev/null || $SUDO docker container inspect ${TRAEFIK_CONTAINER} --format '{{.Config.Image}}' 2>/dev/null || true)
echo "traefik=$(echo "$image" | sed 's/@.*//' | awk -F: 'NF>1{print $NF}' | sed 's/^v//')"
echo "swarm=$($SUDO docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null)"
$SUDO docker network ls --format '{{.Name}}' 2>/dev/null | grep -qx '${NETWORK_NAME}' && echo "network=true" || echo "network=false"
[ -d ${BASE_PATH} ] && echo "mainDirectory=true" || echo "mainDirectory=false"
if [ "$(id -u)" -eq 0 ]; then echo "privilegeMode=root"; elif sudo -n true 2>/dev/null; then echo "privilegeMode=sudo"; else echo "privilegeMode=none"; fi
groups | grep -qw docker && echo "dockerGroup=true" || echo "dockerGroup=false"
`;

export type ValidationResult = {
	docker: { version: string; enabled: boolean };
	rclone: { version: string; enabled: boolean };
	nixpacks: { version: string; enabled: boolean };
	railpack: { version: string; enabled: boolean };
	buildpacks: { version: string; enabled: boolean };
	traefik: { version: string; enabled: boolean };
	isSwarmInstalled: boolean;
	isPanaraCloudNetworkInstalled: boolean;
	isMainDirectoryInstalled: boolean;
	privilegeMode: "root" | "sudo" | "none";
	dockerGroupMember: boolean;
};

export const validateServer = async (host: Host): Promise<ValidationResult> => {
	const output = await runScript(host, validateScript);
	const values = Object.fromEntries(
		output
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => /^\w+=/.test(line))
			.map((line) => [
				line.slice(0, line.indexOf("=")),
				line.slice(line.indexOf("=") + 1),
			]),
	);
	const tool = (key: string) => ({
		version: values[key] || "0.0.0",
		enabled: Boolean(values[key]),
	});
	const privilege = values.privilegeMode;
	return {
		docker: tool("docker"),
		rclone: tool("rclone"),
		nixpacks: tool("nixpacks"),
		railpack: tool("railpack"),
		buildpacks: tool("pack"),
		traefik: tool("traefik"),
		isSwarmInstalled: values.swarm === "active",
		isPanaraCloudNetworkInstalled: values.network === "true",
		isMainDirectoryInstalled: values.mainDirectory === "true",
		privilegeMode:
			privilege === "root" || privilege === "sudo" ? privilege : "none",
		dockerGroupMember: values.dockerGroup === "true",
	};
};

// Security audit (ufw, sshd, fail2ban); idea from
// https://github.com/healthyhost/audit-vps-script.
export const auditScript = `
echo "<<ufw"
if command -v ufw >/dev/null 2>&1; then
	echo "installed=true"
	$SUDO ufw status 2>/dev/null | grep -q "Status: active" && echo "active=true" || echo "active=false"
	echo "defaultIncoming=$($SUDO ufw status verbose 2>/dev/null | grep "Default:" | awk '{print $2}' | head -n1 | tr -d '\\r')"
else
	echo "installed=false"
fi
echo "<<ssh"
if systemctl is-active --quiet sshd || systemctl is-active --quiet ssh; then
	echo "enabled=true"
	SSHD=$(command -v sshd || echo /usr/sbin/sshd)
	$SUDO "$SSHD" -T 2>/dev/null | grep -Ei '^(pubkeyauthentication|permitrootlogin|passwordauthentication|usepam) ' | awk '{print tolower($1) "=" $2}'
else
	echo "enabled=false"
fi
echo "<<fail2ban"
if command -v fail2ban-client >/dev/null 2>&1; then
	echo "installed=true"
	systemctl is-enabled --quiet fail2ban.service 2>/dev/null && echo "enabled=true" || echo "enabled=false"
	systemctl is-active --quiet fail2ban.service 2>/dev/null && echo "active=true" || echo "active=false"
	if $SUDO fail2ban-client status sshd >/dev/null 2>&1; then echo "sshEnabled=true"; else echo "sshEnabled=false"; fi
else
	echo "installed=false"
fi
`;
