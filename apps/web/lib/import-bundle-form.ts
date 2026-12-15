import { z } from "zod";

/** Lowercase letters, digits and single hyphens, from a letter to a letter
    or digit: the names Docker gives its containers and volumes. */
const APP_NAME = /^[a-z](?!.*--)([a-z0-9-]*[a-z0-9])?$/;

/** The Panara Cloud host in the server select; sent as no server. */
export const LOCAL_SERVER = "local";

export const importBundleSchema = z.object({
	name: z
		.string()
		.refine((value) => value.trim() !== "", "Enter a name for the service"),
	appName: z
		.string()
		.min(1, "Enter an app name")
		.regex(
			APP_NAME,
			"Use lowercase letters, digits and single hyphens, from a letter to a letter or digit",
		),
	base64: z.string().trim().min(1, "Paste the bundle to load"),
	serverId: z.string(),
});

export type ImportBundleValues = z.infer<typeof importBundleSchema>;

/** A new import: the app name starts with the project's slug. */
export function importBundleDefaults(projectSlug: string): ImportBundleValues {
	return {
		name: "",
		appName: `${projectSlug}-`,
		base64: "",
		serverId: LOCAL_SERVER,
	};
}

/** The server sent with the preview and the create: none for the host. */
export function importBundleServerId(value: string): string | undefined {
	return !value || value === LOCAL_SERVER ? undefined : value;
}
