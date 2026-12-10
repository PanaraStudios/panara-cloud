import { z } from "zod";

/** The engines a database inside a compose stack can be restored as. */
export type RestoreEngine = "postgres" | "mariadb" | "mysql" | "mongo";

export type RestoreBackupValues = {
	destinationId: string;
	backupFile: string;
	databaseName: string;
	/** Compose only. */
	databaseType: RestoreEngine;
	serviceName: string;
	databaseUser: string;
	/** The user's password; MySQL's root password. */
	databasePassword: string;
};

/** Whose backup is restored: the panel's own data, or a database inside a
    compose stack. (A database service has its own restore page.) */
export type RestoreTarget = "panel" | "compose";

export function restoreDefaults(): RestoreBackupValues {
	return {
		destinationId: "",
		backupFile: "",
		databaseName: "",
		databaseType: "postgres",
		serviceName: "",
		databaseUser: "",
		databasePassword: "",
	};
}

/** Which sign-in fields a compose engine asks for. */
export function restoreCredentials(type: RestoreEngine) {
	return {
		user: type === "postgres" || type === "mariadb" || type === "mongo",
		password: type === "mariadb" || type === "mongo" || type === "mysql",
		rootPassword: type === "mysql",
	};
}

export function restoreSchema(target: RestoreTarget) {
	return z
		.object({
			destinationId: z.string(),
			backupFile: z.string(),
			databaseName: z.string(),
			databaseType: z.enum(["postgres", "mariadb", "mysql", "mongo"]),
			serviceName: z.string(),
			databaseUser: z.string(),
			databasePassword: z.string(),
		})
		.superRefine((values, ctx) => {
			const issue = (path: string, message: string) =>
				ctx.addIssue({ code: "custom", path: [path], message });
			if (!values.destinationId)
				issue("destinationId", "Choose the S3 storage the backup is in");
			if (!values.backupFile)
				issue("backupFile", "Choose the backup file to restore");
			if (target === "panel") return;
			if (!values.serviceName)
				issue("serviceName", "Choose the service the database runs in");
			if (!values.databaseName)
				issue("databaseName", "Enter the database to restore into");
			const needs = restoreCredentials(values.databaseType);
			if (needs.user && !values.databaseUser)
				issue("databaseUser", "Enter the database user");
			if (needs.password && !values.databasePassword)
				issue(
					"databasePassword",
					needs.rootPassword ? "Enter the root password" : "Enter the password",
				);
		});
}

/** The sign-in a compose restore sends for its engine. */
export function composeRestoreCredentials(values: RestoreBackupValues) {
	switch (values.databaseType) {
		case "postgres":
			return { databaseUser: values.databaseUser };
		case "mariadb":
		case "mongo":
			return {
				databaseUser: values.databaseUser,
				databasePassword: values.databasePassword,
			};
		case "mysql":
			return { databasePassword: values.databasePassword };
	}
}
