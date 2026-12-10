import { keyValues, splitSections } from "../shell";
import { installedAndActive, isTrue, ufwState } from "./common";

// Reads the output of auditScript (setup.ts).
export const parseAudit = (output: string) => {
	const sections = splitSections(output);
	const ufw = keyValues(sections.ufw);
	const ssh = keyValues(sections.ssh);
	const fail2ban = keyValues(sections.fail2ban);
	const sshd = (key: string) => ssh[key] ?? "unknown";
	return {
		ufw: ufwState(ufw, "unknown"),
		ssh: {
			enabled: isTrue(ssh, "enabled"),
			keyAuth: isTrue(ssh, "enabled") && ssh.pubkeyauthentication !== "no",
			permitRootLogin: sshd("permitrootlogin"),
			passwordAuth: sshd("passwordauthentication"),
			usePam: sshd("usepam"),
		},
		fail2ban: {
			...installedAndActive(fail2ban),
			enabled: isTrue(fail2ban, "enabled"),
			sshEnabled: String(isTrue(fail2ban, "sshEnabled")),
			sshMode: "normal",
		},
	};
};
