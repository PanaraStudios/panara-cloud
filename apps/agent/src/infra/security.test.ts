import ssh2 from "ssh2";
import { afterEach, describe, expect, test, vi } from "vitest";
import { goldenFile, recordingHost } from "../testing/golden";
import {
	banIp,
	configureFail2ban,
	disconnectSession,
	getExposedPorts,
	getFail2banStatus,
	getPendingUpdates,
	getServerActivity,
	getSshSecurity,
	panelKeyFingerprint,
	parseAudit,
	removeAuthorizedKey,
	setFail2banEnabled,
	unbanIp,
	updateSshSettings,
} from "./security";

vi.mock("node:crypto", async (original) => ({
	...(await original<typeof import("node:crypto")>()),
	randomBytes: (size: number) => Buffer.alloc(size, 0xab),
}));

const golden = goldenFile(`${__dirname}/security.golden.json`);

const PANEL = ["203.0.113.10"];

const later = <T>(run: () => T) => Promise.resolve().then(run);

afterEach(() => {
	vi.useRealTimers();
});

describe("fail2ban", () => {
	test("status reads jails, timed bans and the managed config", async () => {
		const { host, commands } = recordingHost(() =>
			[
				"<<status",
				"installed=true",
				"active=true",
				"<<jails",
				"sshd|2|10|198.51.100.4 198.51.100.5",
				"panara-cloud-manual|0|1|198.51.100.9",
				"<<bans",
				"sshd|198.51.100.4 \t2026-01-01 10:00:00 + 3600 = 2026-01-01 11:00:00",
				"panara-cloud-manual|198.51.100.9 \t2026-01-01 10:00:00 + -1 = 9999-12-31 23:59:59",
				"sshd|not a ban line",
				"<<config",
				"# Managed by Panara Cloud",
				"[DEFAULT]",
				"bantime = 7200",
				"findtime = x",
				"maxretry = 3",
				"ignoreip = 127.0.0.1/8 ::1 192.0.2.1",
				"[sshd]",
				"maxretry = 9",
			].join("\n"),
		);
		const status = await getFail2banStatus(host, PANEL);
		golden("fail2ban-status-script", commands[0]);
		golden("fail2ban-status-result", status);
		expect(status.config).toEqual({
			bantime: 7200,
			findtime: 600,
			maxretry: 3,
			ignoreip: ["192.0.2.1"],
		});
		expect(status.bans).toContainEqual({
			ip: "198.51.100.9",
			jail: "panara-cloud-manual",
			bannedAt: "2026-01-01 10:00:00",
			expiresAt: null,
			permanent: true,
		});
	});

	test("status without fail2ban or a managed config", async () => {
		const { host } = recordingHost(
			() =>
				"<<status\ninstalled=false\nactive=false\n<<jails\n<<bans\n<<config",
		);
		golden("fail2ban-status-empty", await getFail2banStatus(host, []));
	});

	test("configure writes the jail, daemon and backend configs", async () => {
		const { host, commands } = recordingHost();
		const onOutput = vi.fn();
		await configureFail2ban(
			host,
			{
				bantime: 7200.9,
				findtime: 300,
				maxretry: 4,
				ignoreip: ["192.0.2.0/24", "203.0.113.10"],
			},
			PANEL,
			onOutput,
		);
		golden("fail2ban-configure-script", commands[0]);
	});

	test("enable, disable, unban and ban", async () => {
		const { host, commands } = recordingHost();
		await setFail2banEnabled(host, true);
		await setFail2banEnabled(host, false);
		await unbanIp(host, "sshd", "2001:db8::1");
		await banIp(host, "198.51.100.7", PANEL);
		golden("fail2ban-toggle-and-ban-scripts", commands.join("\n----\n"));
		await expect(
			later(() => unbanIp(host, "sshd;rm", "198.51.100.7")),
		).rejects.toThrow("Invalid jail or IP address");
		await expect(
			later(() => unbanIp(host, "sshd", "198.51.100.7;")),
		).rejects.toThrow("Invalid jail or IP address");
		await expect(banIp(host, "999.1.1.1", PANEL)).rejects.toThrow(
			"Invalid IP address",
		);
		await expect(banIp(host, "203.0.113.10", PANEL)).rejects.toThrow(
			"This is the IP of the Panara Cloud panel",
		);
		expect(commands).toHaveLength(4);
	});
});

test("exposed ports", async () => {
	const { host, commands } = recordingHost(() =>
		[
			"<<ss",
			'tcp   LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))',
			'tcp   LISTEN 0 4096 [::]:22 [::]:* users:(("sshd",pid=1,fd=4))',
			'tcp   LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=2,fd=3))',
			'tcp   LISTEN 0 4096 0.0.0.0:2375 0.0.0.0:* users:(("dockerd",pid=3,fd=3))',
			'udp   UNCONN 0 0 [fe80::1%eth0]:5353 [::]:* users:(("avahi",pid=4,fd=3))',
			"tcp   LISTEN 0 4096 *:8081 *:*",
			"raw   UNCONN 0 0 *:1 *:*",
			"<<containers",
			"web\t0.0.0.0:8081->80/tcp, :::8081->80/tcp",
			"\t",
			"<<services",
			"api\t*:8081->3000/tcp",
			"<<ufw",
			"installed=true",
			"active=false",
			"defaultIncoming=",
		].join("\n"),
	);
	const result = await getExposedPorts(host);
	golden("exposed-ports-script", commands[0]);
	golden("exposed-ports-result", result);
	expect(result.ports.map((port) => `${port.protocol}/${port.port}`)).toEqual([
		"tcp/2375",
		"udp/5353",
		"tcp/8081",
		"tcp/22",
	]);
});

test("pending updates", async () => {
	const { host, commands } = recordingHost(() =>
		[
			"<<status",
			"supported=true",
			"rebootRequired=true",
			"checkSucceeded=true",
			"listsUpdatedAt=1700000000",
			"<<pending",
			"openssl",
			"<<reboot",
			"linux-image-generic",
		].join("\n"),
	);
	golden("pending-updates-result", await getPendingUpdates(host));
	golden("pending-updates-script", commands[0]);
	const empty = recordingHost(() => "<<status\nsupported=false");
	golden("pending-updates-unsupported", await getPendingUpdates(empty.host));
});

describe("ssh", () => {
	test("panel key fingerprint from the private or public key", () => {
		const pair = ssh2.utils.generateKeyPairSync("ed25519");
		const fromPrivate = panelKeyFingerprint({ privateKey: pair.private });
		const fromPublic = panelKeyFingerprint({ publicKey: pair.public });
		expect(fromPrivate).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
		expect(fromPublic).toBe(fromPrivate);
		expect(
			panelKeyFingerprint({ privateKey: "garbage", publicKey: pair.public }),
		).toBe(fromPrivate);
		expect(panelKeyFingerprint({ publicKey: " " })).toBeNull();
		expect(panelKeyFingerprint({})).toBeNull();
		expect(
			panelKeyFingerprint({
				publicKey: `ssh-ed25519 ${Buffer.from("key").toString("base64")}`,
			}),
		).toBe("SHA256:LHDhK3oGRvkiefQnx7OOczTY5Tic/xZ6HcMOc/gmtoM");
	});

	test("security overview", async () => {
		const { host, commands } = recordingHost(() =>
			[
				"<<sshd",
				"port 2222",
				"permitrootlogin without-password",
				"passwordauthentication no",
				"maxauthtries 3",
				"<<dropin",
				"present=true",
				"<<keys",
				"2|256 SHA256:abc user@laptop (ED25519)",
				"5|3072 SHA256:def no comment (RSA)",
				"7|garbage",
			].join("\n"),
		);
		const result = await getSshSecurity(host, {
			username: "deploy",
			port: 22,
			panelFingerprint: "SHA256:def",
		});
		golden("ssh-security-script", commands[0]);
		golden("ssh-security-result", result);
		const bare = recordingHost(() => "<<sshd\npubkeyauthentication no");
		golden(
			"ssh-security-defaults",
			await getSshSecurity(bare.host, {
				username: null,
				port: 2200,
				panelFingerprint: null,
			}),
		);
	});

	test("a key whose comment has a | in it is still listed", async () => {
		const { host } = recordingHost(
			() => "<<keys\n3|256 SHA256:abc build|deploy key (ED25519)",
		);
		const { authorizedKeys } = await getSshSecurity(host, {
			username: "root",
			port: 22,
			panelFingerprint: null,
		});
		expect(authorizedKeys).toEqual([
			{
				line: 3,
				bits: 256,
				fingerprint: "SHA256:abc",
				comment: "build|deploy key",
				type: "ED25519",
				usedByPanaraCloud: false,
			},
		]);
	});

	test("update applies a drop-in and confirms over a fresh connection", async () => {
		vi.useFakeTimers();
		const { host, commands } = recordingHost();
		const fresh = recordingHost();
		const reconnect = vi
			.fn()
			.mockRejectedValueOnce(new Error("refused"))
			.mockResolvedValue(fresh.host);
		const update = updateSshSettings(
			host,
			{
				passwordAuthentication: false,
				permitRootLogin: "prohibit-password",
				maxAuthTries: 3.7,
			},
			"root",
			reconnect,
		);
		await vi.runAllTimersAsync();
		await update;
		expect(reconnect).toHaveBeenCalledTimes(2);
		golden("ssh-update-script", commands[0]);
		golden("ssh-update-confirm", fresh.commands[0]);

		const other = recordingHost();
		const second = updateSshSettings(
			other.host,
			{ passwordAuthentication: true, permitRootLogin: "no", maxAuthTries: 6 },
			"deploy",
			async () => fresh.host,
		);
		await vi.runAllTimersAsync();
		await second;
		golden("ssh-update-script-password-no-root", other.commands[0]);
	});

	test("update refuses to lock out root and reports a failed reconnect", async () => {
		const { host, commands } = recordingHost();
		await expect(
			updateSshSettings(
				host,
				{
					passwordAuthentication: false,
					permitRootLogin: "no",
					maxAuthTries: 3,
				},
				"root",
				async () => host,
			),
		).rejects.toThrow("Panara Cloud connects to this server as root");
		expect(commands).toEqual([]);

		vi.useFakeTimers();
		const update = updateSshSettings(
			host,
			{
				passwordAuthentication: false,
				permitRootLogin: "yes",
				maxAuthTries: 3,
			},
			"root",
			async () => {
				throw new Error("refused");
			},
		);
		const outcome = expect(update).rejects.toThrow(
			"Panara Cloud could not reconnect after applying the SSH settings. They will be reverted automatically within 60 seconds",
		);
		await vi.runAllTimersAsync();
		await outcome;
		golden("ssh-update-script-root-yes", commands[0]);
	});

	test("removing an authorized key", async () => {
		const { host, commands } = recordingHost();
		const fingerprint = `SHA256:${"A".repeat(43)}`;
		await removeAuthorizedKey(host, fingerprint, "SHA256:other");
		golden("ssh-remove-key-script", commands[0]);
		await expect(
			removeAuthorizedKey(host, "SHA256:short'", null),
		).rejects.toThrow("Invalid key fingerprint");
		await expect(
			removeAuthorizedKey(host, fingerprint, fingerprint),
		).rejects.toThrow("This is the key Panara Cloud uses");
		expect(commands).toHaveLength(1);
	});
});

describe("activity", () => {
	test("sessions, logins and failed attempts", async () => {
		const { host, commands } = recordingHost(() =>
			[
				"<<sessions",
				"root     pts/0        2026-01-01 10:00 (198.51.100.1)",
				"deploy   tty1         2026-01-01 09:00",
				"<<logins",
				"root     pts/0        198.51.100.1     Thu Jan  1 10:00   still logged in",
				"<<failed",
				"     40 198.51.100.4",
				"      3 2001:db8::5",
				"      1 not-an-ip",
				"<<failedSummary",
				"44 3",
				"<<failedSource",
				"file",
			].join("\n"),
		);
		const activity = await getServerActivity(host, PANEL);
		golden("activity-script", commands[0]);
		golden("activity-result", activity);
		const journal = recordingHost(() => "<<failedSource\njournal");
		golden("activity-journal-empty", await getServerActivity(journal.host, []));
	});

	test("disconnecting a session bans first", async () => {
		const { host, commands } = recordingHost();
		await disconnectSession(host, "pts/3", "198.51.100.4", PANEL);
		await disconnectSession(host, "tty1", undefined, PANEL);
		golden("disconnect-scripts", commands.join("\n----\n"));
		await expect(
			disconnectSession(host, "pts/3; reboot", undefined, PANEL),
		).rejects.toThrow("Invalid terminal");
		expect(commands).toHaveLength(3);
	});
});

test("audit parsing", () => {
	golden(
		"audit-result",
		parseAudit(
			[
				"<<ufw",
				"installed=true",
				"active=true",
				"defaultIncoming=deny",
				"<<ssh",
				"enabled=true",
				"pubkeyauthentication=yes",
				"permitrootlogin=no",
				"passwordauthentication=no",
				"usepam=yes",
				"<<fail2ban",
				"installed=true",
				"enabled=true",
				"active=false",
				"sshEnabled=true",
			].join("\n"),
		),
	);
	golden("audit-empty", parseAudit(""));
});
