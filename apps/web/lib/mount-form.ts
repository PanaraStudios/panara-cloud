import { z } from "zod";

export type MountType = "volume" | "bind" | "file";
export type MountServiceKind =
	| "application"
	| "compose"
	| "libsql"
	| "mariadb"
	| "mongo"
	| "mysql"
	| "postgres"
	| "redis";

export const MOUNT_TYPES: readonly MountType[] = ["volume", "bind", "file"];

export type MountFormValues = {
	type: MountType;
	/** Where it appears in the container. */
	mountPath: string;
	/** The volume name or the host path. */
	source: string;
	/** A file mount's name; empty takes the last part of the mount path. */
	filePath: string;
	content: string;
};

/** The type a new mount starts as: the `?type=` of the link, else a file. */
export function mountDefaults(type: string | null): MountFormValues {
	return {
		type: MOUNT_TYPES.includes(type as MountType)
			? (type as MountType)
			: "file",
		mountPath: "",
		source: "",
		filePath: "",
		content: "",
	};
}

type StoredMount =
	| { type: "volume"; mountPath: string; volumeName: string }
	| { type: "bind"; mountPath: string; hostPath: string }
	| {
			type: "file";
			mountPath: string;
			filePath: string;
			content?: string | null;
	  };

export function mountValues(stored: StoredMount): MountFormValues {
	return {
		type: stored.type,
		mountPath: stored.mountPath,
		source:
			stored.type === "volume"
				? stored.volumeName
				: stored.type === "bind"
					? stored.hostPath
					: "",
		filePath: stored.type === "file" ? stored.filePath : "",
		content: stored.type === "file" ? (stored.content ?? "") : "",
	};
}

export function baseName(path: string) {
	return path.split("/").filter(Boolean).pop() ?? path;
}

/** A Compose file mount may leave the path empty: the file is written next
    to the compose file. */
export function mountPathOptional(kind: MountServiceKind, type: MountType) {
	return kind === "compose" && type === "file";
}

/** The name a file mount is saved under. */
export function mountFileName(values: MountFormValues) {
	return values.filePath.trim() || baseName(values.mountPath.trim());
}

export function mountSchema(kind: MountServiceKind) {
	return z
		.object({
			type: z.enum(["volume", "bind", "file"]),
			mountPath: z.string(),
			source: z.string(),
			filePath: z.string(),
			content: z.string(),
		})
		.superRefine((values, ctx) => {
			const path = values.mountPath.trim();
			const pathMissing =
				!mountPathOptional(kind, values.type) && !path.startsWith("/");
			if (pathMissing) {
				ctx.addIssue({
					code: "custom",
					path: ["mountPath"],
					message: path
						? "The mount path must be absolute, like /etc/app/config.yml"
						: "Enter the path in the container",
				});
			}
			const source = values.source.trim();
			// A file's name comes from the path, so it is asked for only once the
			// path is right.
			if (values.type === "file") {
				if (!pathMissing && !mountFileName(values)) {
					ctx.addIssue({
						code: "custom",
						path: ["filePath"],
						message: "Give the file a name",
					});
				}
			} else if (values.type === "volume" && !source) {
				ctx.addIssue({
					code: "custom",
					path: ["source"],
					message: "Name the volume",
				});
			} else if (values.type === "bind" && !source.startsWith("/")) {
				ctx.addIssue({
					code: "custom",
					path: ["source"],
					message: source
						? "The host path must be absolute, like /srv/data"
						: "Enter the directory on the server",
				});
			}
		});
}

/** The mount sent to `create` / `update`. */
export function mountInput(values: MountFormValues) {
	const path = values.mountPath.trim();
	if (values.type === "file") {
		return {
			type: "file" as const,
			filePath: mountFileName(values),
			content: values.content,
			mountPath: path,
		};
	}
	if (values.type === "volume") {
		return {
			type: "volume" as const,
			volumeName: values.source.trim(),
			mountPath: path,
		};
	}
	return {
		type: "bind" as const,
		hostPath: values.source.trim(),
		mountPath: path,
	};
}

/** The editor's highlighting, from the file's name. */
export function mountLanguage(path: string) {
	const name = path.toLowerCase();
	if (name.endsWith(".yml") || name.endsWith(".yaml")) return "yaml";
	if (name.endsWith(".json")) return "json";
	if (name.endsWith(".css")) return "css";
	if (name.endsWith(".sh") || name.endsWith(".bash")) return "shell";
	return "properties";
}

/** What the form says about the copy of a file mount on the server: it
    differs from the saved content ("differs"), or the editor now holds it
    ("loaded"). Nothing while the server's copy is unknown or the same. */
export function hostFileState(
	saved: string,
	onHost: string | null,
	editor: string,
): "differs" | "loaded" | null {
	if (onHost === null || onHost === saved) return null;
	return editor === onHost ? "loaded" : "differs";
}
