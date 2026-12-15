import { createHash, randomBytes } from "node:crypto";
import ssh2 from "ssh2";
import type { Host } from "../../host/types";
import { quote } from "../../lib/shell";
import {
	type Block,
	FIND_SSHD,
	fail,
	hasCommand,
	ifThen,
	lines,
	reportFlag,
	script,
	section,
} from "../script";
import { keyValues, runScript, splitSections } from "../shell";
import {
	columns,
	isTrue,
	MANAGED_HEADER,
	refuseUnless,
	words,
	writeFileStep,
} from "./common";

const SSHD_FILES = {
	main: "/etc/ssh/sshd_config",
	dropin: "/etc/ssh/sshd_config.d/00-panara-cloud.conf",
	dropinBackup: "/etc/ssh/sshd_config.d/.00-panara-cloud.conf.prev",
	mainBackup: "/etc/ssh/sshd_config.panara-cloud.bak",
	// Holds the token of the change waiting for confirmation.
	pending: "/run/panara-cloud-ssh-pending",
};

const ROLLBACK_SECONDS = 60;
const RECONNECT_TRIES = 5;

const ROOT_LOGIN = ["yes", "prohibit-password", "no"] as const;
export type PermitRootLogin = (typeof ROOT_LOGIN)[number];

// What sshd does when its config doesn't say.
const SSHD_DEFAULTS = {
	passwordAuthentication: false,
	permitRootLogin: "prohibit-password" as PermitRootLogin,
	maxAuthTries: 6,
};

export type SshSettings = typeof SSHD_DEFAULTS;

const sha256Fingerprint = (publicKeyBlob: Buffer) =>
	`SHA256:${createHash("sha256").update(publicKeyBlob).digest("base64").replace(/=+$/, "")}`;

// The fingerprint of the key Panara Cloud signs in with. The private key is
// the authority: nothing checks that the stored public key matches it.
export const panelKeyFingerprint = (key: {
	privateKey?: string | null;
	publicKey?: string | null;
}): string | null => {
	if (key.privateKey) {
		const parsed = ssh2.utils.parseKey(key.privateKey);
		const usable = [parsed].flat()[0];
		if (usable && !(usable instanceof Error)) {
			return sha256Fingerprint(usable.getPublicSSH());
		}
	}
	const encoded = key.publicKey?.trim().split(/\s+/)[1];
	return encoded ? sha256Fingerprint(Buffer.from(encoded, "base64")) : null;
};

// `sshd -T` prints settings in lower case; older sshd says without-password.
const ROOT_LOGIN_MODES = new Map<string, PermitRootLogin>([
	...ROOT_LOGIN.map((mode) => [mode, mode] as const),
	["without-password", "prohibit-password"],
]);

const effectiveSshd = (keys: string[]) =>
	`$SUDO "$SSHD" -T 2>/dev/null | grep -Ei '^(${keys.join("|")}) '`;

const AUTHORIZED_KEYS = 'f="$HOME/.ssh/authorized_keys"';
const KEY_FINGERPRINT = `printf '%s\\n' "$line" | ssh-keygen -lf /dev/stdin 2>/dev/null`;

// Walks authorized_keys line by line; `skip` runs for blank and comment
// lines, and `$i` counts every line when `numbered`.
const eachAuthorizedKey = (
	skip: string,
	body: Block,
	numbered = false,
): Block => [
	'while IFS= read -r line || [ -n "$line" ]; do',
	[
		numbered && "i=$((i+1))",
		`case "$line" in '' | '#'*) ${skip} ;; esac`,
		...body,
	],
	'done < "$f"',
];

const sshOverviewScript = script([
	FIND_SSHD,
	section("sshd"),
	`${effectiveSshd([
		"port",
		"permitrootlogin",
		"passwordauthentication",
		"pubkeyauthentication",
		"maxauthtries",
	])} || true`,
	section("dropin"),
	reportFlag("present", `[ -f ${SSHD_FILES.dropin} ]`),
	section("keys"),
	AUTHORIZED_KEYS,
	...ifThen('[ -f "$f" ]', [
		"i=0",
		...eachAuthorizedKey(
			"continue",
			[`fp=$(${KEY_FINGERPRINT}) || continue`, `printf '%s|%s\\n' "$i" "$fp"`],
			true,
		),
	]),
]);

// `<line>|<bits> <fingerprint> <comment> (<type>)` per key.
const authorizedKey = (row: string, panelFingerprint: string | null) => {
	const [line, listing = ""] = columns(row, 2);
	const [, bits, fingerprint = "", comment = "", type = ""] =
		/^(\d+)\s+(\S+)\s+(.*)\s+\(([^)]+)\)$/.exec(listing) ?? [];
	if (!bits) return [];
	return [
		{
			line: Number(line),
			bits: Number(bits),
			fingerprint,
			comment: comment === "no comment" ? "" : comment,
			type,
			usedByPanaraCloud: fingerprint === panelFingerprint,
		},
	];
};

export const getSshSecurity = async (
	host: Host,
	context: {
		username: string | null;
		port: number | null;
		panelFingerprint: string | null;
	},
) => {
	const sections = splitSections(await runScript(host, sshOverviewScript));
	// `sshd -T` prints `<lowercase keyword> <value>` lines.
	const effective = new Map<string, string>();
	for (const row of sections.sshd ?? []) {
		const [keyword = "", ...value] = words(row);
		effective.set(keyword.toLowerCase(), value.join(" "));
	}
	const settings: SshSettings = {
		passwordAuthentication: effective.get("passwordauthentication") === "yes",
		permitRootLogin:
			ROOT_LOGIN_MODES.get(effective.get("permitrootlogin") ?? "") ??
			SSHD_DEFAULTS.permitRootLogin,
		maxAuthTries:
			Number(effective.get("maxauthtries")) || SSHD_DEFAULTS.maxAuthTries,
	};
	return {
		username: context.username,
		port: Number(effective.get("port")) || context.port,
		settings,
		pubkeyAuthentication: effective.get("pubkeyauthentication") !== "no",
		managedByPanaraCloud: isTrue(keyValues(sections.dropin), "present"),
		authorizedKeys: (sections.keys ?? []).flatMap((row) =>
			authorizedKey(row, context.panelFingerprint),
		),
	};
};

const yesNo = (value: boolean) => (value ? "yes" : "no");

// Puts back what the change replaced; runs as root, from the failure path of
// the apply script or from the rollback timer.
const RESTORE_SSHD: Block = [
	`if [ -f ${SSHD_FILES.dropinBackup} ]; then mv ${SSHD_FILES.dropinBackup} ${SSHD_FILES.dropin}; else rm -f ${SSHD_FILES.dropin}; fi`,
	`if [ -f ${SSHD_FILES.mainBackup} ]; then mv ${SSHD_FILES.mainBackup} ${SSHD_FILES.main}; fi`,
];

type PendingChange = { token: string; confirmFile: string; timerFile: string };

const pendingChange = (): PendingChange => {
	const token = randomBytes(8).toString("hex");
	return {
		token,
		confirmFile: `/tmp/panara-cloud-ssh-confirm-${token}`,
		timerFile: `/tmp/panara-cloud-ssh-revert-${token}.sh`,
	};
};

// Runs detached on the server: unless the confirm file shows up in time, and
// this change is still the pending one, the previous config comes back.
const rollbackTimer = ({ token, confirmFile, timerFile }: PendingChange) =>
	`${lines([
		`sleep ${ROLLBACK_SECONDS}`,
		`if [ -f ${confirmFile} ]; then rm -f ${confirmFile} ${timerFile}; exit 0; fi`,
		`if [ "$(cat ${SSHD_FILES.pending} 2>/dev/null)" = "${token}" ]; then`,
		"",
		...RESTORE_SSHD,
		"systemctl reload ssh 2>/dev/null || systemctl reload sshd",
		`rm -f ${SSHD_FILES.pending}`,
		"fi",
		`rm -f ${timerFile}`,
	])}\n`;

const sshdDropin = (settings: SshSettings) =>
	`${[
		MANAGED_HEADER,
		`PasswordAuthentication ${yesNo(settings.passwordAuthentication)}`,
		`ChallengeResponseAuthentication ${yesNo(settings.passwordAuthentication)}`,
		`PermitRootLogin ${settings.permitRootLogin}`,
		`MaxAuthTries ${Math.trunc(settings.maxAuthTries)}`,
	].join("\n")}\n`;

// What `sshd -T` must print once the drop-in is in effect.
const expectedEffective = (settings: SshSettings) => [
	`grep -qx "passwordauthentication ${yesNo(settings.passwordAuthentication)}"`,
	`grep -qxE "permitrootlogin (${
		settings.permitRootLogin === "prohibit-password"
			? "prohibit-password|without-password"
			: settings.permitRootLogin
	})"`,
	`grep -qx "maxauthtries ${Math.trunc(settings.maxAuthTries)}"`,
];

const applySshScript = (settings: SshSettings, change: PendingChange) => {
	const { dropin, dropinBackup, main, mainBackup, pending } = SSHD_FILES;
	const checks = expectedEffective(settings).map(
		(check) => `printf '%s\\n' "$EFFECTIVE" | ${check}`,
	);
	return script([
		"set -e",
		FIND_SSHD,
		"# A change still waiting for confirmation shares the backup files, so a second one would break its rollback",
		...ifThen(
			`[ -n "$($SUDO find ${pending} -mmin -3 2>/dev/null)" ]`,
			fail(
				"Another SSH change is still waiting for confirmation, try again in a minute",
			),
		),
		`echo ${change.token} | $SUDO tee ${pending} >/dev/null`,
		"fail() {",
		[
			`$SUDO sh -c '${lines(RESTORE_SSHD).replace(/\n/g, "; ")}'`,
			`$SUDO rm -f ${pending}`,
			...fail("$1"),
		],
		"}",
		"$SUDO mkdir -p /etc/ssh/sshd_config.d",
		`$SUDO rm -f ${mainBackup}`,
		"# sshd keeps the first value it reads, so the drop-in must be included before any other directive",
		`FIRST_DIRECTIVE=$($SUDO grep -vE '^[[:space:]]*(#|$)' ${main} | head -n 1)`,
		...ifThen(
			`! printf '%s\\n' "$FIRST_DIRECTIVE" | grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\\.d/\\*\\.conf'`,
			[
				`$SUDO cp ${main} ${mainBackup}`,
				`$SUDO sed -i '1i Include /etc/ssh/sshd_config.d/*.conf' ${main}`,
			],
		),
		`if [ -f ${dropin} ]; then $SUDO cp ${dropin} ${dropinBackup}; else $SUDO rm -f ${dropinBackup}; fi`,
		writeFileStep(sshdDropin(settings), dropin),
		'$SUDO "$SSHD" -t || fail "Invalid SSH configuration, changes were reverted"',
		'EFFECTIVE=$($SUDO "$SSHD" -T 2>/dev/null)',
		`${checks[0]} \\`,
		...checks.slice(1).map((check) => [`&& ${check} \\`]),
		[
			'|| fail "Another SSH configuration file overrides these settings, changes were reverted"',
		],
		writeFileStep(rollbackTimer(change), change.timerFile),
		`$SUDO nohup sh ${change.timerFile} </dev/null >/dev/null 2>&1 &`,
		'kill -0 $! 2>/dev/null || fail "Could not schedule the automatic rollback, changes were reverted"',
		"$SUDO systemctl reload ssh 2>/dev/null || $SUDO systemctl reload sshd",
	]);
};

const pause = (ms: number) =>
	new Promise((resolve) => {
		setTimeout(resolve, ms);
	});

// Confirms from a new connection, which is what proves the change didn't lock
// Panara Cloud out; sshd may refuse connections for a moment while reloading.
const confirmOverFreshConnection = async (
	change: PendingChange,
	reconnect: () => Promise<Host>,
) => {
	const { mainBackup, dropinBackup, pending } = SSHD_FILES;
	for (let tries = 0; tries < RECONNECT_TRIES; tries++) {
		await pause(2000);
		const fresh = await reconnect().catch(() => null);
		if (!fresh) continue;
		const confirmed = await runScript(
			fresh,
			`$SUDO touch ${change.confirmFile} && $SUDO rm -f ${mainBackup} ${dropinBackup} ${pending}`,
		)
			.then(() => true)
			.catch(() => false)
			.finally(() => fresh.close());
		if (confirmed) return true;
	}
	return false;
};

// Applies an sshd drop-in that reverts itself after ROLLBACK_SECONDS unless a
// fresh connection confirms it.
export const updateSshSettings = async (
	host: Host,
	settings: SshSettings,
	username: string,
	reconnect: () => Promise<Host>,
) => {
	refuseUnless(
		username !== "root" || settings.permitRootLogin !== "no",
		"Panara Cloud connects to this server as root. Use 'prohibit-password' instead of disabling root login, or connect with a sudo user first",
	);
	const change = pendingChange();
	await runScript(host, applySshScript(settings, change));
	refuseUnless(
		await confirmOverFreshConnection(change, reconnect),
		`Panara Cloud could not reconnect after applying the SSH settings. They will be reverted automatically within ${ROLLBACK_SECONDS} seconds`,
	);
};

export const removeAuthorizedKey = async (
	host: Host,
	fingerprint: string,
	panelFingerprint: string | null,
) => {
	refuseUnless(
		/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint),
		"Invalid key fingerprint",
	);
	refuseUnless(
		panelFingerprint !== fingerprint,
		"This is the key Panara Cloud uses to connect to the server and can't be removed",
	);
	const keep = `printf '%s\\n' "$line" >> "$tmp"`;
	await runScript(
		host,
		script([
			"set -e",
			AUTHORIZED_KEYS,
			`target=${quote(fingerprint)}`,
			"# Without the lock, two removals at once both rewrite the original file and one of the keys comes back",
			...ifThen(hasCommand("flock"), [
				'exec 9>"$f.panara-cloud.lock"',
				'flock -w 30 9 || { echo "Another key removal is in progress, try again" >&2; exit 1; }',
			]),
			"tmp=$(mktemp)",
			"removed=0",
			...eachAuthorizedKey(`${keep}; continue`, [
				`fp=$(${KEY_FINGERPRINT} | awk '{print $2}')`,
				'if [ "$fp" = "$target" ]; then removed=$((removed+1)); continue; fi',
				keep,
			]),
			'if [ "$removed" -eq 0 ]; then rm -f "$tmp"; echo "Key not found" >&2; exit 1; fi',
			'cp "$f" "$f.panara-cloud.bak"',
			"# Writing through the existing file keeps its owner and permissions",
			'cat "$tmp" > "$f"',
			'rm -f "$tmp"',
		]),
	);
};
