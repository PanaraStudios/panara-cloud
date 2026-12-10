import { z } from "zod";

export type ExternalAccessKind =
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql";

const port = z.string().refine((value) => {
	const text = value.trim();
	if (text === "") return true;
	if (!/^\d+$/.test(text)) return false;
	return Number(text) <= 65535;
}, "Use a port number from 0 to 65535");

/** Ports as typed; an empty one turns that public port off. */
export const externalAccessSchema = z.object({
	externalPort: port,
	externalGRPCPort: port,
	externalAdminPort: port,
});

export type ExternalAccessValues = z.infer<typeof externalAccessSchema>;

/** Each engine's usual port, as an example in the empty field. */
export const DEFAULT_PORT: Record<ExternalAccessKind, string> = {
	postgres: "5432",
	mysql: "3306",
	mariadb: "3306",
	mongo: "27017",
	redis: "6379",
	libsql: "8080",
};

type StoredPorts = {
	externalPort?: number | null;
	externalGRPCPort?: number | null;
	externalAdminPort?: number | null;
};

const text = (value: number | null | undefined) =>
	value === null || value === undefined ? "" : String(value);

export const externalAccessValues = (
	stored: StoredPorts,
): ExternalAccessValues => ({
	externalPort: text(stored.externalPort),
	externalGRPCPort: text(stored.externalGRPCPort),
	externalAdminPort: text(stored.externalAdminPort),
});

const portOrNull = (value: string) => {
	const parsed = Number.parseInt(value.trim(), 10);
	return Number.isNaN(parsed) ? null : parsed;
};

/** What `saveExternalPort` gets besides the id: libsql sends its three
    ports, the other engines only the one. */
export function externalAccessInput(
	kind: ExternalAccessKind,
	values: ExternalAccessValues,
) {
	if (kind === "libsql") {
		return {
			externalPort: portOrNull(values.externalPort),
			externalGRPCPort: portOrNull(values.externalGRPCPort),
			externalAdminPort: portOrNull(values.externalAdminPort),
		};
	}
	return { externalPort: portOrNull(values.externalPort) };
}

type Connection = {
	databaseUser?: string | null;
	databasePassword?: string | null;
	databaseName?: string | null;
	replicaSets?: boolean | null;
	serverIp?: string | null;
};

/** The URL that reaches the database from outside on `port`. */
export function externalConnectionUrl(
	kind: ExternalAccessKind,
	data: Connection,
	port: number | string,
): string {
	const { databaseUser: user, databasePassword: password } = data;
	const host = `${data.serverIp}:${port}`;
	switch (kind) {
		case "postgres":
			return `postgresql://${user}:${password}@${host}/${data.databaseName}`;
		case "mysql":
			return `mysql://${user}:${password}@${host}/${data.databaseName}`;
		case "mariadb":
			return `mariadb://${user}:${password}@${host}/${data.databaseName}`;
		case "mongo": {
			const params = `authSource=admin${data.replicaSets ? "" : "&directConnection=true"}`;
			return `mongodb://${user}:${password}@${host}/?${params}`;
		}
		case "redis":
			return `redis://default:${password}@${host}`;
		case "libsql":
			return `http://${user}:${password}@${host}`;
	}
}
