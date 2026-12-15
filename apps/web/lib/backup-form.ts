import { z } from "zod";

/* The backup schedule form without its screen: what it holds, how a stored
   schedule becomes its values, how its values are checked, and what each
   backend call receives. */

export type BackupEngine = "postgres" | "mariadb" | "mysql" | "mongo";
export type BackupDatabaseType = BackupEngine | "web-server" | "libsql";
export type BackupKind = "database" | "compose";

/** The engines a database in a compose stack can be, in the order offered. */
export const COMPOSE_ENGINES = [
	{ value: "postgres", label: "PostgreSQL" },
	{ value: "mariadb", label: "MariaDB" },
	{ value: "mysql", label: "MySQL" },
	{ value: "mongo", label: "MongoDB" },
] as const satisfies readonly { value: BackupEngine; label: string }[];

export type BackupFormValues = {
	backupType: BackupKind;
	databaseType: BackupDatabaseType;
	serviceName: string;
	database: string;
	/** Compose only: the user the dump runs as ("root" for MySQL). */
	databaseUser: string;
	/** Compose only, write-only: the password of that user. */
	databasePassword: string;
	schedule: string;
	enabled: boolean;
	destinationId: string;
	prefix: string;
	customName: string;
	keepLatestCount: string;
	includeEncryptionKey: boolean;
};

/** A database's own name is fixed for the panel and libSQL. */
export function fixedDatabase(type: BackupDatabaseType): string | null {
	if (type === "web-server") return "panara-cloud";
	if (type === "libsql") return "iku.db";
	return null;
}

export function backupDefaults(
	backupType: BackupKind,
	databaseType: BackupDatabaseType,
): BackupFormValues {
	return {
		backupType,
		databaseType,
		serviceName: "",
		database: fixedDatabase(databaseType) ?? "",
		databaseUser: "",
		databasePassword: "",
		schedule: "",
		enabled: true,
		destinationId: "",
		prefix: "/",
		customName: "",
		keepLatestCount: "",
		includeEncryptionKey: true,
	};
}

type StoredServiceBackup = {
	owner: { kind: string };
	databaseType: string;
	database: string;
	serviceName?: string;
	databaseUser?: string;
	cronExpression: string;
	enabled: boolean;
	destinationId: string;
	prefix: string;
	customName?: string;
	keepLatestCount?: number;
};

type StoredPanelBackup = {
	cronExpression: string;
	enabled: boolean;
	destinationId: string;
	prefix: string;
	keepLatestCount?: number;
	includeEncryptionKey?: boolean;
};

const countText = (count: number | undefined) =>
	count === undefined ? "" : String(count);

export function serviceBackupValues(
	backup: StoredServiceBackup,
): BackupFormValues {
	const databaseType = backup.databaseType as BackupDatabaseType;
	return {
		...backupDefaults(
			backup.owner.kind === "compose" ? "compose" : "database",
			databaseType,
		),
		database: backup.database,
		serviceName: backup.serviceName ?? "",
		databaseUser: backup.databaseUser ?? "",
		schedule: backup.cronExpression,
		enabled: backup.enabled,
		destinationId: backup.destinationId,
		prefix: backup.prefix,
		customName: backup.customName ?? "",
		keepLatestCount: countText(backup.keepLatestCount),
	};
}

export function panelBackupValues(backup: StoredPanelBackup): BackupFormValues {
	return {
		...backupDefaults("database", "web-server"),
		schedule: backup.cronExpression,
		enabled: backup.enabled,
		destinationId: backup.destinationId,
		prefix: backup.prefix,
		keepLatestCount: countText(backup.keepLatestCount),
		includeEncryptionKey: backup.includeEncryptionKey ?? false,
	};
}

const ENGINE_NAMES: Record<BackupEngine, string> = {
	postgres: "PostgreSQL",
	mariadb: "MariaDB",
	mysql: "MySQL",
	mongo: "MongoDB",
};

/** Which credentials a compose database asks for. */
export function credentialFields(type: BackupDatabaseType) {
	return {
		user: type === "postgres" || type === "mariadb" || type === "mongo",
		password: type === "mariadb" || type === "mongo" || type === "mysql",
		rootPassword: type === "mysql",
	};
}

const CUSTOM_NAME = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)?$/;

/** `creating`: a new schedule needs its password; an existing one keeps the
    stored password unless a new one is typed. */
export function backupSchema(creating: boolean) {
	return z
		.object({
			backupType: z.enum(["database", "compose"]),
			databaseType: z.enum([
				"postgres",
				"mariadb",
				"mysql",
				"mongo",
				"web-server",
				"libsql",
			]),
			serviceName: z.string(),
			database: z.string().min(1, "Enter the database's name"),
			databaseUser: z.string(),
			databasePassword: z.string(),
			schedule: z
				.string()
				.trim()
				.min(1, "Pick a schedule or type a cron expression"),
			enabled: z.boolean(),
			destinationId: z.string().min(1, "Choose where the backups go"),
			prefix: z.string().min(1, "Enter a folder; / is the bucket's root"),
			customName: z
				.string()
				.trim()
				.max(100, "Keep the name to 100 characters or fewer")
				.regex(
					CUSTOM_NAME,
					"Start with a letter or a number; use only letters, numbers, dots, hyphens and underscores",
				),
			keepLatestCount: z
				.string()
				.trim()
				.refine(
					(value) => value === "" || Number.isFinite(Number(value)),
					"Enter a number, or leave it empty to keep every backup",
				),
			includeEncryptionKey: z.boolean(),
		})
		.superRefine((data, ctx) => {
			if (data.backupType !== "compose") return;
			if (!data.serviceName) {
				ctx.addIssue({
					code: "custom",
					path: ["serviceName"],
					message: "Choose the service that runs the database",
				});
			}
			const engine = data.databaseType as BackupEngine;
			const needs = credentialFields(engine);
			if (needs.user && !data.databaseUser) {
				ctx.addIssue({
					code: "custom",
					path: ["databaseUser"],
					message: `Enter the ${ENGINE_NAMES[engine]} user`,
				});
			}
			if (creating && needs.password && !data.databasePassword) {
				ctx.addIssue({
					code: "custom",
					path: ["databasePassword"],
					message: needs.rootPassword
						? "Enter the MySQL root password"
						: `Enter the ${ENGINE_NAMES[engine]} password`,
				});
			}
		});
}

/** The stored count: empty and 0 both mean "keep every backup". */
const keepLatest = (text: string) => Number(text.trim()) || undefined;

export function panelBackupFields(values: BackupFormValues) {
	return {
		destinationId: values.destinationId,
		cronExpression: values.schedule.trim(),
		enabled: values.enabled,
		prefix: values.prefix,
		keepLatestCount: keepLatest(values.keepLatestCount),
		includeEncryptionKey: values.includeEncryptionKey,
	};
}

export function serviceBackupFields(values: BackupFormValues) {
	const compose = values.backupType === "compose";
	const needs = credentialFields(values.databaseType);
	return {
		// The panel's own schedules go through `panelBackupFields`.
		databaseType: values.databaseType as Exclude<
			BackupDatabaseType,
			"web-server"
		>,
		database: values.database,
		destinationId: values.destinationId,
		cronExpression: values.schedule.trim(),
		enabled: values.enabled,
		prefix: values.prefix,
		customName: values.customName.trim() || undefined,
		keepLatestCount: keepLatest(values.keepLatestCount),
		serviceName: compose ? values.serviceName || undefined : undefined,
		databaseUser: compose
			? needs.rootPassword
				? "root"
				: needs.user
					? values.databaseUser
					: undefined
			: undefined,
	};
}

/** The password `setCredentials` stores after a save, when one was typed. */
export function backupPassword(values: BackupFormValues): string | null {
	if (values.backupType !== "compose") return null;
	if (!credentialFields(values.databaseType).password) return null;
	return values.databasePassword || null;
}
