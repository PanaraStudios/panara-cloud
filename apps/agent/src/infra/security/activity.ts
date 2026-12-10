import type { Host } from "../../host/types";
import { quote } from "../../lib/shell";
import { fail, firstOf, hasCommand, ifThen, script, section } from "../script";
import { runScript, splitSections } from "../shell";
import { isIp, refuseUnless } from "./common";
import { banIp } from "./fail2ban";

const FAILED_LOGIN_PATTERNS = [
	"Failed password",
	"Invalid user",
	"Connection closed by invalid user",
	"authentication failure",
];

const SSHD_JOURNAL = "$SUDO journalctl _COMM=sshd _COMM=sshd-session";

// Where failed logins are read from: the journal when sshd logs there,
// otherwise the tail of the first auth log file that exists.
const AUTH_LOG_FILES = ["/var/log/auth.log", "/var/log/secure"];

const activityScript = script([
	section("sessions"),
	"who 2>/dev/null || true",
	section("logins"),
	"last -i -w -n 20 2>/dev/null | grep -vE '^(reboot|wtmp|$)' || true",
	section("failed"),
	'LOGS=""',
	"SOURCE=none",
	...firstOf([
		[
			`${hasCommand("journalctl")} && [ -n "$(${SSHD_JOURNAL} -n 1 -q --no-pager 2>/dev/null)" ]`,
			[
				"SOURCE=journal",
				`LOGS=$(${SSHD_JOURNAL} --since "24 hours ago" --no-pager -o cat 2>/dev/null || true)`,
			],
		],
		...AUTH_LOG_FILES.map(
			(file) =>
				[
					`[ -f ${file} ]`,
					["SOURCE=file", `LOGS=$($SUDO tail -n 50000 ${file})`],
				] as const,
		),
	]),
	`COUNTS=$(printf '%s\\n' "$LOGS" | grep -E "${FAILED_LOGIN_PATTERNS.join("|")}" \\`,
	[
		`| grep -oE "from [0-9a-fA-F:.]+" | awk '{print $2}' | sort | uniq -c | sort -rn || true)`,
	],
	`printf '%s\\n' "$COUNTS" | head -1000`,
	section("failedSummary"),
	`printf '%s\\n' "$COUNTS" | awk 'NF { total += $1; ips++ } END { print total + 0, ips + 0 }'`,
	section("failedSource"),
	'echo "$SOURCE"',
]);

const words = (row: string) => row.trim().split(/\s+/);

export const getServerActivity = async (host: Host, panelIps: string[]) => {
	const sections = splitSections(await runScript(host, activityScript));
	const [total, uniqueIps] = words(sections.failedSummary?.[0] ?? "");
	return {
		activeSessions: (sections.sessions ?? []).map((row) => {
			const [user = "", terminal = "", ...since] = words(row);
			return {
				user,
				terminal,
				since: since.join(" ").replace(/\s*\(.*\)$/, ""),
				from: /\(([^)]+)\)/.exec(row)?.[1] ?? null,
			};
		}),
		recentLogins: (sections.logins ?? []).map((row) => {
			const [user = "", terminal = "", from = "", ...when] = words(row);
			return { user, terminal, from, when: when.join(" ") };
		}),
		failedLogins: (sections.failed ?? []).flatMap((row) => {
			const [count, ip] = words(row);
			return ip && isIp(ip) ? [{ ip, attempts: Number(count) || 0 }] : [];
		}),
		failedLoginsTotal: Number(total) || 0,
		failedLoginsUniqueIps: Number(uniqueIps) || 0,
		// A log file can't be cut at 24 hours, so it covers its last 50,000 lines.
		failedLoginsWindow:
			sections.failedSource?.[0] === "file" ? "logFile" : "24h",
		panelIps,
	};
};

export const disconnectSession = async (
	host: Host,
	terminal: string,
	banIpAddress: string | undefined,
	panelIps: string[],
) => {
	refuseUnless(/^(pts\/\d+|tty\d+)$/.test(terminal), "Invalid terminal");
	// The ban goes first so the user can't reconnect in between.
	if (banIpAddress) await banIp(host, banIpAddress, panelIps);
	await runScript(
		host,
		script(
			ifThen(
				`! $SUDO pkill -KILL -t ${quote(terminal)}`,
				fail(`No active session found on ${terminal}`),
			),
		),
	);
};
