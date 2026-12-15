import { z } from "zod";

/* The registry form without its screen: its values, its checks and what
   create, update and the sign-in test receive. */

export type RegistryFormValues = {
	registryName: string;
	registryUrl: string;
	imagePrefix: string;
	username: string;
	password: string;
	/** A server id, "none" or "" for the panel host. */
	serverId: string;
};

export function registryDefaults(): RegistryFormValues {
	return {
		registryName: "",
		registryUrl: "",
		imagePrefix: "",
		username: "",
		password: "",
		serverId: "",
	};
}

type StoredRegistry = {
	registryName: string;
	registryUrl: string;
	imagePrefix?: string | null;
	username: string;
};

/** A saved registry as form values; its password is never sent back. */
export function registryValues(stored: StoredRegistry): RegistryFormValues {
	return {
		registryName: stored.registryName,
		registryUrl: stored.registryUrl,
		imagePrefix: stored.imagePrefix || "",
		username: stored.username,
		password: "",
		serverId: "",
	};
}

// A hostname with an optional port, no protocol and no path: example.com,
// registry.example.com, [::1], example.com:5000.
const HOST =
	/^(?:\[[^\]]+\]|[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,253}[a-zA-Z0-9])?)(?::\d+)?$/;

export function isRegistryHost(value: string) {
	const trimmed = value.trim();
	if (!trimmed) return true;
	if (/^https?:\/\//i.test(trimmed) || trimmed.includes("/")) return false;
	return HOST.test(trimmed);
}

/** The fields the sign-in test reads when it uses typed credentials. */
export const SIGN_IN_FIELDS = ["registryUrl", "username", "password"] as const;

/** Editing, an empty password keeps the saved one. */
export function registrySchema(creating: boolean) {
	return z.object({
		registryName: z.string().min(1, "Enter a name for the registry"),
		registryUrl: z
			.string()
			.refine(
				isRegistryHost,
				"Enter the hostname only, such as ghcr.io, without https:// or a path",
			),
		imagePrefix: z.string(),
		username: z.string().min(1, "Enter the username"),
		password: creating
			? z.string().min(1, "Enter the password or token")
			: z.string(),
		serverId: z.string(),
	});
}

/** The server to sign in on: none means the panel host. */
export function registryServerId(serverId: string) {
	return serverId && serverId !== "none" ? serverId : undefined;
}

/** What create and update receive; the password only when one was typed. */
export function registryFields(values: RegistryFormValues) {
	return {
		registryName: values.registryName,
		username: values.username,
		registryUrl: values.registryUrl || "",
		imagePrefix: values.imagePrefix,
		password: values.password ? values.password : undefined,
		serverId: registryServerId(values.serverId),
	};
}
