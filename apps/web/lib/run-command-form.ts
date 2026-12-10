import { z } from "zod";

/** An application's start command: the command and its arguments, one per
    row. */
export const appCommandSchema = z.object({
	command: z.string(),
	args: z.array(
		z.object({
			value: z.string().min(1, "Enter the argument, or remove it"),
		}),
	),
});

export type AppCommandValues = z.infer<typeof appCommandSchema>;

export const appCommandValues = (stored: {
	command?: string | null;
	args?: string[] | null;
}): AppCommandValues => ({
	command: stored.command || "",
	args: (stored.args ?? []).map((value) => ({ value })),
});

/** What `applications.update` gets besides the id. */
export const appCommandInput = (values: AppCommandValues) => ({
	command: values.command,
	args: values.args.map((arg) => arg.value).filter(Boolean),
});

/** A compose stack's deploy command and the pull switch. */
export const composeCommandSchema = z.object({
	command: z.string(),
	pullImages: z.boolean(),
});

export type ComposeCommandValues = z.infer<typeof composeCommandSchema>;

export const composeCommandValues = (stored: {
	command?: string | null;
	pullImages?: boolean | null;
}): ComposeCommandValues => ({
	command: stored.command || "",
	pullImages: stored.pullImages ?? false,
});

/** A database's image, command and arguments. */
export const databaseCommandSchema = appCommandSchema.extend({
	dockerImage: z
		.string()
		.refine(
			(value) => value.trim() !== "",
			"Enter the image, such as postgres:18",
		),
});

export type DatabaseCommandValues = z.infer<typeof databaseCommandSchema>;

export const databaseCommandValues = (stored: {
	dockerImage?: string | null;
	command?: string | null;
	args?: string[] | null;
}): DatabaseCommandValues => ({
	dockerImage: stored.dockerImage || "",
	...appCommandValues(stored),
});

/** What `databases.update` gets besides the id: no command is null. */
export const databaseCommandInput = (values: DatabaseCommandValues) => ({
	dockerImage: values.dockerImage,
	command: values.command || null,
	args: appCommandInput(values).args,
});

/** Where a Postgres image keeps its data: under its major version from 18. */
export const postgresDataPath = (dockerImage: string): string => {
	const version = Number.parseInt(
		dockerImage.match(/postgres:(\d+)/)?.[1] ?? "",
		10,
	);
	return version >= 18
		? `/var/lib/postgresql/${version}/docker`
		: "/var/lib/postgresql/data";
};

const POSTGRES_DATA_PATH = /^\/var\/lib\/postgresql(\/|$)/;

/** A Postgres image whose data directory no data volume is mounted at. */
export function postgresMountMismatch(
	dockerImage: string,
	mounts: { type: string; mountPath: string }[],
): { expectedPath: string; currentPath: string } | null {
	if (!dockerImage) return null;
	const dataMounts = mounts.filter(
		(mount) =>
			mount.type === "volume" && POSTGRES_DATA_PATH.test(mount.mountPath),
	);
	if (dataMounts.length === 0) return null;
	const expectedPath = postgresDataPath(dockerImage);
	if (dataMounts.some((mount) => mount.mountPath === expectedPath)) return null;
	return {
		expectedPath,
		currentPath: dataMounts.map((mount) => mount.mountPath).join(", "),
	};
}
