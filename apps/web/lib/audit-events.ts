// The audit log's rows as sentences ("Alex deleted project shop") and CSV.
// Action names come from packages/backend/convex/lib/auditActions.ts.

export type AuditRow = {
	at: number;
	actorType: "user" | "apiKey" | "agent" | "system" | "anonymous";
	actorUserId?: string;
	actorName?: string;
	actorEmail?: string;
	action: string;
	targetType?: string;
	targetId?: string;
	targetName?: string;
	outcome: "success" | "denied" | "failed";
	ip?: string;
	userAgent?: string;
	details?: Record<string, string | number | boolean>;
};

type Phrase = (row: AuditRow, target: string) => string;

const SERVICE_KINDS: Record<string, string> = {
	application: "application",
	compose: "compose service",
	database: "database",
};

const named =
	(noun: string): Phrase =>
	(_, target) =>
		target ? `${noun} ${target}` : `a ${noun}`;

const verb =
	(text: string, noun?: string): Phrase =>
	(row, target) =>
		noun ? `${text} ${named(noun)(row, target)}` : text;

const service =
	(text: string): Phrase =>
	(row, target) =>
		`${text} ${SERVICE_KINDS[row.targetType ?? ""] ?? "service"}${target ? ` ${target}` : ""}`;

const signInMethod = (row: AuditRow) => {
	switch (row.details?.method) {
		case "passkey":
			return " with a passkey";
		case "totp":
			return " with an authenticator code";
		case "backup_code":
			return " with a backup code";
		default:
			return "";
	}
};

const CONFIRM_METHODS: Record<string, string> = {
	password: "their password",
	passkey: "a passkey",
	totp: "an authenticator code",
};

export const AUDIT_ACTION_LABELS: Record<
	string,
	{ label: string; phrase: Phrase }
> = {
	"auth.sign_in": {
		label: "Signed in",
		phrase: (row) => `signed in${signInMethod(row)}`,
	},
	"auth.sign_in_failed": {
		label: "Failed sign-in",
		phrase: (row) => `failed to sign in${signInMethod(row)}`,
	},
	"auth.sign_out": { label: "Signed out", phrase: verb("signed out") },
	"auth.password_change": {
		label: "Password changed",
		phrase: verb("changed their password"),
	},
	"auth.password_reset_request": {
		label: "Password reset requested",
		phrase: verb("asked for a password reset link"),
	},
	"auth.password_reset": {
		label: "Password reset",
		phrase: verb("reset their password"),
	},
	"auth.email_change_request": {
		label: "Email change requested",
		phrase: (row) =>
			`asked to change their email address${row.details?.newEmail ? ` to ${row.details.newEmail}` : ""}`,
	},
	"auth.email_change": {
		label: "Email changed",
		phrase: (row) =>
			`changed their email address${row.details?.to ? ` to ${row.details.to}` : ""}`,
	},
	"auth.two_factor_enable": {
		label: "Two-factor turned on",
		phrase: verb("turned on two-factor authentication"),
	},
	"auth.two_factor_disable": {
		label: "Two-factor turned off",
		phrase: verb("turned off two-factor authentication"),
	},
	"auth.two_factor_failed": {
		label: "Wrong second-factor code",
		phrase: (row) =>
			row.details?.method === "backup_code"
				? "entered a wrong backup code"
				: "entered a wrong authenticator code",
	},
	"auth.backup_codes_regenerate": {
		label: "Backup codes regenerated",
		phrase: verb("generated new backup codes"),
	},
	"auth.passkey_add": {
		label: "Passkey added",
		phrase: verb("added", "passkey"),
	},
	"auth.passkey_remove": {
		label: "Passkey removed",
		phrase: verb("removed a passkey"),
	},
	"auth.session_revoke": {
		label: "Session signed out",
		phrase: (row) =>
			row.details?.scope === "one"
				? "signed out one of their sessions"
				: "signed out their other sessions",
	},
	"auth.step_up": {
		label: "Identity confirmed",
		phrase: (row) => {
			const method = CONFIRM_METHODS[String(row.details?.method)] ?? "";
			return row.outcome === "success"
				? `confirmed their identity${method ? ` with ${method}` : ""}`
				: `failed to confirm their identity${method ? ` with ${method}` : ""}`;
		},
	},
	"organization.create": {
		label: "Organization created",
		phrase: verb("created", "organization"),
	},
	"organization.update": {
		label: "Organization updated",
		phrase: verb("updated", "organization"),
	},
	"organization.delete": {
		label: "Organization deleted",
		phrase: verb("deleted", "organization"),
	},
	"organization.security_update": {
		label: "Security settings changed",
		phrase: (row) =>
			row.details?.requireStepUp
				? 'turned on "Confirm identity for dangerous actions"'
				: 'turned off "Confirm identity for dangerous actions"',
	},
	"invitation.create": {
		label: "Invitation sent",
		phrase: (row, target) =>
			`invited ${target || "someone"}${row.details?.role ? ` as ${row.details.role}` : ""}`,
	},
	"invitation.accept": {
		label: "Invitation accepted",
		phrase: verb("accepted an invitation"),
	},
	"invitation.decline": {
		label: "Invitation declined",
		phrase: verb("declined an invitation"),
	},
	"invitation.cancel": {
		label: "Invitation cancelled",
		phrase: (_, target) =>
			`cancelled the invitation${target ? ` for ${target}` : ""}`,
	},
	"member.create": {
		label: "Account created",
		phrase: (_, target) => `created an account for ${target || "someone"}`,
	},
	"member.remove": {
		label: "Member removed",
		phrase: (_, target) => `removed ${target || "a member"}`,
	},
	"member.leave": {
		label: "Member left",
		phrase: verb("left the organization"),
	},
	"member.role_change": {
		label: "Role changed",
		phrase: (row, target) =>
			`changed the role of ${target || "a member"}${row.details?.role ? ` to ${row.details.role}` : ""}`,
	},
	"member.permissions_change": {
		label: "Permissions changed",
		phrase: (_, target) => `changed the permissions of ${target || "a member"}`,
	},
	"member.deactivate": {
		label: "Account deactivated",
		phrase: (_, target) => `deactivated ${target || "an account"}`,
	},
	"member.reactivate": {
		label: "Account reactivated",
		phrase: (_, target) => `reactivated ${target || "an account"}`,
	},
	"member.password_reset_link": {
		label: "Reset link created",
		phrase: (_, target) =>
			`created a password reset link for ${target || "a member"}`,
	},
	"account.delete": {
		label: "Account deleted",
		phrase: (_, target) => `deleted the account ${target || ""}`.trim(),
	},
	"api_key.create": {
		label: "API key created",
		phrase: verb("created", "API key"),
	},
	"api_key.revoke": {
		label: "API key revoked",
		phrase: verb("revoked", "API key"),
	},
	"oauth.grant": {
		label: "App connected",
		phrase: verb("connected", "app"),
	},
	"oauth.revoke": {
		label: "App disconnected",
		phrase: verb("disconnected", "app"),
	},
	"oauth.reuse": {
		label: "App disconnected: token reused",
		phrase: (_, target) =>
			`disconnected ${target || "an app"} because a used code or token was presented again`,
	},
	"oauth.code_mismatch": {
		label: "App connection stopped: code did not match",
		phrase: (_, target) =>
			`stopped connecting ${target || "an app"} because its code came back with a different verifier, redirect or resource`,
	},
	"project.create": {
		label: "Project created",
		phrase: verb("created", "project"),
	},
	"project.delete": {
		label: "Project deleted",
		phrase: verb("deleted", "project"),
	},
	"project.env_update": {
		label: "Project variables changed",
		phrase: verb("changed the shared variables of", "project"),
	},
	"project.export": {
		label: "Project exported with secrets",
		phrase: (row, target) =>
			`exported ${named("project")(row, target)} with its secrets`,
	},
	"environment.delete": {
		label: "Environment deleted",
		phrase: verb("deleted", "environment"),
	},
	"environment.env_update": {
		label: "Environment variables changed",
		phrase: verb("changed the shared variables of", "environment"),
	},
	"service.delete": { label: "Service deleted", phrase: service("deleted") },
	"service.deploy": { label: "Deployed", phrase: service("deployed") },
	"service.redeploy": {
		label: "Redeployed",
		phrase: (row, target) =>
			service(row.details?.rebuild ? "rebuilt" : "redeployed")(row, target),
	},
	"service.start": { label: "Started", phrase: service("started") },
	"service.stop": { label: "Stopped", phrase: service("stopped") },
	"service.reload": { label: "Reloaded", phrase: service("reloaded") },
	"service.restart": { label: "Restarted", phrase: service("restarted") },
	"volume.delete": {
		label: "Volume deleted",
		phrase: (_, target) => `deleted volume ${target || ""}`.trim(),
	},
	"backup.delete": {
		label: "Backup schedule deleted",
		phrase: (row) =>
			row.targetType === "volumeBackup"
				? "deleted a volume backup schedule"
				: "deleted a database backup schedule",
	},
	"backup.restore": {
		label: "Backup restored",
		phrase: (row, target) =>
			`restored a backup over ${SERVICE_KINDS[row.targetType ?? ""] ?? "service"}${target ? ` ${target}` : ""}`,
	},
	"service.env_update": {
		label: "Service variables changed",
		phrase: service("changed the environment variables of"),
	},
	"service.password_change": {
		label: "Database password changed",
		phrase: (row, target) =>
			`changed the ${row.details?.user === "root" ? "root " : ""}password of database${target ? ` ${target}` : ""}`,
	},
	"service.webhook_regenerate": {
		label: "Deploy webhook regenerated",
		phrase: service("regenerated the deploy webhook of"),
	},
	"basic_auth.create": {
		label: "Basic auth user added",
		phrase: verb("added", "basic auth user"),
	},
	"basic_auth.update": {
		label: "Basic auth user edited",
		phrase: verb("edited", "basic auth user"),
	},
	"basic_auth.delete": {
		label: "Basic auth user removed",
		phrase: verb("removed", "basic auth user"),
	},
	"server.update": {
		label: "Server connection changed",
		phrase: (row, target) =>
			`changed how Panara Cloud connects to server${target ? ` ${target}` : ""}${row.details?.changed ? ` (${row.details.changed})` : ""}`,
	},
	"server.host_key_reset": {
		label: "Server host key reset",
		phrase: (_, target) =>
			`reset the trusted host key of server${target ? ` ${target}` : ""}`,
	},
	"instance.update": {
		label: "Panel setting changed",
		phrase: (row) =>
			`changed a Panara Cloud server setting${row.details?.what ? ` (${row.details.what})` : ""}`,
	},
	"email.provider_update": {
		label: "Email provider changed",
		phrase: (_, target) =>
			`changed the instance email provider${target ? ` to ${target}` : ""}`,
	},
	"email.provider_remove": {
		label: "Email provider disconnected",
		phrase: (_, target) =>
			`disconnected the instance email provider${target ? ` ${target}` : ""}`,
	},
	"server.setup_script_update": {
		label: "Setup script changed",
		phrase: (row, target) =>
			`${row.details?.reset ? "reset" : "changed"} the setup script of server${target ? ` ${target}` : ""}`,
	},
	"panel.restore": {
		label: "Panel restored",
		phrase: (_, target) =>
			`restored the panel from a backup${target ? ` (${target})` : ""}`,
	},
	"terminal.open": {
		label: "Terminal opened",
		phrase: (row) =>
			row.targetType === "server"
				? "opened a terminal on a server"
				: row.targetType === "sandbox"
					? "opened a sandbox terminal"
					: "opened a terminal in a container",
	},
	"files.open": {
		label: "File browser opened",
		phrase: (row, target) =>
			`opened the file browser on ${row.targetType === "volume" ? "volume" : "container"}${target ? ` ${target}` : ""}`,
	},
	"schedule.create": {
		label: "Schedule created",
		phrase: verb("created", "scheduled command"),
	},
	"schedule.update": {
		label: "Schedule changed",
		phrase: (row, target) =>
			row.details?.enabled === true
				? `turned on scheduled command ${target}`.trim()
				: row.details?.enabled === false
					? `turned off scheduled command ${target}`.trim()
					: `changed scheduled command ${target}`.trim(),
	},
	"schedule.delete": {
		label: "Schedule deleted",
		phrase: verb("deleted", "scheduled command"),
	},
	"schedule.run": {
		label: "Schedule run",
		phrase: verb("ran", "scheduled command"),
	},
	"traefik.update": {
		label: "Traefik configuration changed",
		phrase: (row, target) =>
			`changed the Traefik configuration${row.details?.what ? ` (${row.details.what})` : ""}${target ? ` on ${target}` : ""}`,
	},
	"server.create": { label: "Server added", phrase: verb("added", "server") },
	"server.delete": {
		label: "Server removed",
		phrase: verb("removed", "server"),
	},
	"domain.create": { label: "Domain added", phrase: verb("added", "domain") },
	"domain.delete": {
		label: "Domain removed",
		phrase: verb("removed", "domain"),
	},
	"ssh_key.create": {
		label: "SSH key added",
		phrase: verb("added", "SSH key"),
	},
	"ssh_key.update": {
		label: "SSH key edited",
		phrase: verb("edited", "SSH key"),
	},
	"ssh_key.delete": {
		label: "SSH key deleted",
		phrase: verb("deleted", "SSH key"),
	},
	"registry.create": {
		label: "Registry added",
		phrase: verb("added", "registry"),
	},
	"registry.update": {
		label: "Registry edited",
		phrase: verb("edited", "registry"),
	},
	"registry.delete": {
		label: "Registry deleted",
		phrase: verb("deleted", "registry"),
	},
	"git_provider.create": {
		label: "Git provider added",
		phrase: verb("added", "Git provider"),
	},
	"git_provider.update": {
		label: "Git provider edited",
		phrase: verb("edited", "Git provider"),
	},
	"git_provider.delete": {
		label: "Git provider deleted",
		phrase: verb("deleted", "Git provider"),
	},
	"vault_provider.create": {
		label: "Secret manager added",
		phrase: verb("added", "secret manager"),
	},
	"vault_provider.update": {
		label: "Secret manager edited",
		phrase: verb("edited", "secret manager"),
	},
	"vault_provider.delete": {
		label: "Secret manager deleted",
		phrase: verb("deleted", "secret manager"),
	},
	"notification.create": {
		label: "Notification added",
		phrase: verb("added", "notification"),
	},
	"notification.update": {
		label: "Notification edited",
		phrase: verb("edited", "notification"),
	},
	"notification.delete": {
		label: "Notification deleted",
		phrase: verb("deleted", "notification"),
	},
	"destination.create": {
		label: "S3 destination added",
		phrase: verb("added", "S3 destination"),
	},
	"destination.update": {
		label: "S3 destination edited",
		phrase: verb("edited", "S3 destination"),
	},
	"destination.delete": {
		label: "S3 destination deleted",
		phrase: verb("deleted", "S3 destination"),
	},
	"dns_provider.create": {
		label: "DNS provider added",
		phrase: verb("added", "DNS provider"),
	},
	"dns_provider.update": {
		label: "DNS provider edited",
		phrase: verb("edited", "DNS provider"),
	},
	"dns_provider.delete": {
		label: "DNS provider deleted",
		phrase: verb("deleted", "DNS provider"),
	},
	"dns_record.create": {
		label: "DNS record added",
		phrase: (row, target) =>
			`added DNS record ${row.details?.type ?? ""} ${row.details?.name ?? ""}`
				.replace(/\s+/g, " ")
				.trim() + (target ? ` through ${target}` : ""),
	},
	"dns_record.update": {
		label: "DNS record changed",
		phrase: (row, target) =>
			`changed DNS record ${row.details?.type ?? ""} ${row.details?.name ?? ""}`
				.replace(/\s+/g, " ")
				.trim() + (target ? ` through ${target}` : ""),
	},
	"dns_record.delete": {
		label: "DNS record deleted",
		phrase: (_, target) =>
			`deleted a DNS record${target ? ` through ${target}` : ""}`,
	},
	"telemetry.create": {
		label: "Telemetry provider added",
		phrase: verb("added", "telemetry provider"),
	},
	"telemetry.update": {
		label: "Telemetry provider edited",
		phrase: verb("edited", "telemetry provider"),
	},
	"telemetry.delete": {
		label: "Telemetry provider deleted",
		phrase: verb("deleted", "telemetry provider"),
	},
	"telemetry.targets_update": {
		label: "Telemetry shipping changed",
		phrase: (_, target) =>
			`changed where${target ? ` ${target}` : ""} ships logs and metrics`,
	},
};

/** Who did it, as the log names them. */
export function actorLabel(row: AuditRow): string {
	switch (row.actorType) {
		case "user":
			return row.actorName || row.actorEmail || "Someone";
		case "apiKey":
			return `API key ${row.actorName ?? ""}`.trim();
		case "agent":
			return "The Panara Cloud agent";
		case "system":
			return "Panara Cloud";
		case "anonymous":
			return row.actorEmail ? `Someone as ${row.actorEmail}` : "Someone";
	}
}

/** "Alex deleted project shop". */
export function describeAuditEvent(row: AuditRow): string {
	const entry = AUDIT_ACTION_LABELS[row.action];
	const target = row.targetName ?? "";
	const phrase = entry ? entry.phrase(row, target) : `did ${row.action}`;
	return `${actorLabel(row)} ${phrase}`;
}

const OUTCOMES: Record<AuditRow["outcome"], string> = {
	success: "Done",
	denied: "Refused",
	failed: "Failed",
};

export const outcomeLabel = (outcome: AuditRow["outcome"]) => OUTCOMES[outcome];

// A cell a spreadsheet would run as a formula is kept as text.
const cell = (value: string | number | undefined) => {
	const text = value === undefined ? "" : String(value);
	const safe = /^[\s]*[=+\-@]|^[\t\r]/.test(text) ? `'${text}` : text;
	return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export const AUDIT_CSV_HEADER = [
	"Time (UTC)",
	"Event",
	"Action",
	"Outcome",
	"Actor",
	"Actor email",
	"Target type",
	"Target",
	"Reported IP",
	"User agent",
	"Details",
];

export function auditCsv(rows: AuditRow[]): string {
	const lines = rows.map((row) =>
		[
			new Date(row.at).toISOString(),
			describeAuditEvent(row),
			row.action,
			outcomeLabel(row.outcome),
			actorLabel(row),
			row.actorEmail,
			row.targetType,
			row.targetName ?? row.targetId,
			row.ip,
			row.userAgent,
			row.details ? JSON.stringify(row.details) : "",
		]
			.map(cell)
			.join(","),
	);
	return `${[AUDIT_CSV_HEADER.join(","), ...lines].join("\r\n")}\r\n`;
}
