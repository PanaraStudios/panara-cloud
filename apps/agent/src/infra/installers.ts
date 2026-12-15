// Install steps of the server setup script, which runs with $OS_TYPE,
// $DOCKER_VERSION, $SUDO_CMD (empty for root) and command_exists defined.
import { BASE_PATH } from "../lib/constants";
import {
	type Block,
	type CaseArm,
	caseOf,
	hasCommand,
	ifThen,
	script,
} from "./script";

export const NIXPACKS_VERSION = "1.41.0";
export const RAILPACK_VERSION = "0.15.4";
export const BUILDPACKS_VERSION = "0.40.11";

const quiet = (command: string) => `$SUDO_CMD ${command} >/dev/null`;
const silent = (command: string) => `$SUDO_CMD ${command} >/dev/null 2>&1`;
const quoted = (...ids: string[]) => ids.map((id) => `"${id}"`);

export const reportDockerVersion = script(
	ifThen(
		hasCommand("docker"),
		[
			"INSTALLED_DOCKER_VERSION=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)",
			...ifThen('[ -z "$INSTALLED_DOCKER_VERSION" ]', [
				"INSTALLED_DOCKER_VERSION=$(docker --version 2>/dev/null | awk '{print $3}' | tr -d ',' || true)",
			]),
			'DOCKER_VERSION_REPORT="${INSTALLED_DOCKER_VERSION:-unknown} (already installed)"',
		],
		['DOCKER_VERSION_REPORT="$DOCKER_VERSION (will be installed)"'],
	),
);

// What every distro installs, with its neighbours in each package list.
const TOOLS = "git git-lfs jq openssl";

const UTILITIES: CaseArm[] = [
	[
		["arch"],
		[
			`$SUDO_CMD pacman -Sy --noconfirm --needed unzip curl wget ${TOOLS} >/dev/null || true`,
		],
	],
	[
		["alpine"],
		[
			"$SUDO_CMD sed -i '/^#.*\\/community/s/^#//' /etc/apk/repositories",
			quiet("apk update"),
			quiet(`apk add curl wget ${TOOLS} sudo unzip tar`),
		],
	],
	[
		["ubuntu", "debian", "raspbian"],
		[
			"export DEBIAN_FRONTEND=noninteractive",
			quiet("apt-get update -y"),
			quiet(`apt-get install -y unzip curl wget ${TOOLS}`),
		],
	],
	[
		[
			"centos",
			"fedora",
			"rhel",
			"ol",
			"rocky",
			"almalinux",
			"opencloudos",
			"amzn",
		],
		ifThen(
			'[ "$OS_TYPE" = "amzn" ]',
			[quiet(`dnf install -y wget ${TOOLS}`)],
			[
				...ifThen("! command -v dnf >/dev/null", [quiet("yum install -y dnf")]),
				...ifThen("! command -v curl >/dev/null", [
					quiet("dnf install -y curl"),
				]),
				quiet(`dnf install -y wget ${TOOLS} unzip`),
			],
		),
	],
	[
		["sles", "opensuse-leap", "opensuse-tumbleweed"],
		[quiet("zypper refresh"), quiet(`zypper install -y curl wget ${TOOLS}`)],
	],
];

export const installUtilities = script(caseOf("$OS_TYPE", UTILITIES));

const startDocker = [
	silent("systemctl start docker"),
	silent("systemctl enable docker"),
];

const DOCKER_CE = "docker-ce docker-ce-cli containerd.io docker-compose-plugin";
const dockerRepo = (distro: string) =>
	`https://download.docker.com/linux/${distro}/docker-ce.repo`;

// Distros with their own packages; the rest use get.docker.com.
const DOCKER_PACKAGES: CaseArm[] = [
	[
		quoted("almalinux", "rocky", "centos", "rhel", "ol"),
		[
			silent(`dnf config-manager --add-repo=${dockerRepo("centos")}`),
			silent(`dnf install -y ${DOCKER_CE}`),
			...startDocker,
		],
	],
	[
		quoted("opencloudos"),
		[
			silent("dnf install -y docker"),
			// dockerd refuses --live-restore in Swarm mode.
			...ifThen('[ -f "/etc/sysconfig/docker" ]', [
				silent(
					"sed -i 's/--live-restore[^[:space:]]*//' /etc/sysconfig/docker",
				),
				silent("sed -i 's/--live-restore//' /etc/sysconfig/docker"),
				silent("sed -i 's/  */ /g' /etc/sysconfig/docker"),
			]),
			...[...startDocker].reverse(),
		],
	],
	[
		quoted("alpine"),
		[
			silent("apk add docker docker-cli-compose"),
			silent("rc-update add docker default"),
			silent("service docker start"),
		],
	],
	[
		quoted("arch"),
		[
			silent("pacman -Sy docker docker-compose --noconfirm"),
			silent("systemctl enable --now docker.service"),
		],
	],
	[
		quoted("amzn"),
		[
			silent("dnf install docker -y"),
			"DOCKER_CONFIG=/usr/local/lib/docker",
			silent("mkdir -p $DOCKER_CONFIG/cli-plugins"),
			silent(
				"curl -sL https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m) -o $DOCKER_CONFIG/cli-plugins/docker-compose",
			),
			silent("chmod +x $DOCKER_CONFIG/cli-plugins/docker-compose"),
			...startDocker,
		],
	],
	[
		quoted("fedora"),
		[
			...ifThen(
				'[ -x "$(command -v dnf5)" ]',
				[
					silent(
						`dnf config-manager addrepo --from-repofile=${dockerRepo("fedora")} --overwrite`,
					),
				],
				[silent(`dnf config-manager --add-repo=${dockerRepo("fedora")}`)],
			),
			silent(`dnf install -y ${DOCKER_CE}`),
			...startDocker,
		],
	],
	[
		["*"],
		[
			...ifThen('[ "$OS_TYPE" = "ubuntu" ] && [ "$OS_VERSION" = "24.10" ]', [
				'echo "Docker automated installation is not supported on Ubuntu 24.10 (non-LTS release). Please install Docker manually."',
				"exit 1",
			]),
			"curl -s https://get.docker.com | $SUDO_CMD sh -s -- --version $DOCKER_VERSION 2>&1",
			...ifThen(
				'[ "$OS_TYPE" = "rocky" ] || [ "$OS_TYPE" = "centos" ]',
				startDocker,
			),
		],
	],
];

const dockerPresent = '[ -x "$(command -v docker)" ]';

export const installDocker = script([
	...ifThen('[ -x "$(command -v snap)" ]', [
		...ifThen("snap list docker >/dev/null 2>&1", [
			'echo " - Docker is installed via snap, which Panara Cloud does not support."',
			'echo "   Remove it (snap remove docker) and run the setup again."',
			"exit 1",
		]),
	]),
	"",
	...ifThen(
		`! ${dockerPresent}`,
		[
			'echo " - Docker is not installed. Installing Docker. It may take a while."',
			...caseOf("$OS_TYPE", DOCKER_PACKAGES),
			...ifThen(`! ${dockerPresent}`, [
				'echo " - Docker could not be installed automatically. Please visit https://docs.docker.com/engine/install/ and install Docker manually to continue."',
				"exit 1",
			]),
			'echo " - Docker installed successfully."',
		],
		['echo " - Docker is installed."'],
	),
]);

// Skips a tool that is already on the PATH.
const unlessInstalled = (command: string, name: string, install: Block) =>
	ifThen(
		`command_exists ${command}`,
		[`echo "${name} already installed ✅"`],
		install,
	);

export const installRClone = script(
	unlessInstalled("rclone", "RClone", [
		"curl https://rclone.org/install.sh | $SUDO_CMD bash",
		"RCLONE_VERSION=$(rclone --version | head -n 1 | awk '{print $2}' | sed 's/^v//')",
		'echo "RClone version $RCLONE_VERSION installed ✅"',
	]),
);

// Nixpacks and Railpack ship the same kind of install script, which reads
// the version to install from <NAME>_VERSION.
const fromInstallScript = (name: string, version: string, site: string) => {
	const variable = `${name.toUpperCase()}_VERSION`;
	return script(
		unlessInstalled(name.toLowerCase(), name, [
			`export ${variable}=${version}`,
			`$SUDO_CMD env ${variable}=$${variable} bash -c "$(curl -fsSL https://${site}/install.sh)"`,
			`echo "${name} version $${variable} installed ✅"`,
		]),
	);
};

export const installNixpacks = fromInstallScript(
	"Nixpacks",
	NIXPACKS_VERSION,
	"nixpacks.com",
);

export const installRailpack = fromInstallScript(
	"Railpack",
	RAILPACK_VERSION,
	"railpack.com",
);

export const installBuildpacks = script([
	'SUFFIX=""',
	...ifThen('[ "$SYS_ARCH" = "aarch64" ] || [ "$SYS_ARCH" = "arm64" ]', [
		'SUFFIX="-arm64"',
	]),
	...unlessInstalled("pack", "Buildpacks", [
		`BUILDPACKS_VERSION=${BUILDPACKS_VERSION}`,
		'curl -sSL "https://github.com/buildpacks/pack/releases/download/v$BUILDPACKS_VERSION/pack-v$BUILDPACKS_VERSION-linux$SUFFIX.tgz" | $SUDO_CMD tar -C /usr/local/bin/ --no-same-owner -xzv pack',
		'echo "Buildpacks version $BUILDPACKS_VERSION installed ✅"',
	]),
]);

// Lets a sudo user run docker without sudo once they log in again.
export const setupPermissions = script(
	ifThen(
		'[ -n "$SUDO_CMD" ]',
		[
			...ifThen(
				"! groups $CURRENT_USER | grep -qw docker",
				[
					"$SUDO_CMD usermod -aG docker $CURRENT_USER",
					'echo "User $CURRENT_USER added to docker group ✅"',
				],
				['echo "User $CURRENT_USER already in docker group ✅"'],
			),
			`$SUDO_CMD chown -R $CURRENT_USER:$CURRENT_USER ${BASE_PATH}`,
			'echo "Permissions configured for $CURRENT_USER ✅"',
		],
		['echo "Running as root, no extra permissions needed ✅"'],
	),
);
