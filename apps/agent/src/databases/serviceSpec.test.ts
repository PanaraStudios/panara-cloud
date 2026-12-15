import { describe, test } from "vitest";
import { goldenFile } from "../testing/golden";
import { buildServiceSpec, type DatabaseServiceInput } from "./service";

const golden = goldenFile(`${__dirname}/serviceSpec.golden.json`);

const base: DatabaseServiceInput = {
	databaseId: "db1",
	organizationId: "org1",
	projectId: "p1",
	environmentId: "e1",
	engine: "postgres",
	name: "Main",
	appName: "main-abc123",
	dockerImage: "postgres:17",
	replicas: 1,
	env: "TZ=UTC",
	projectEnv: "SHARED=1",
	environmentEnv: "",
	credentials: {
		databaseName: "shop",
		databaseUser: "shop",
		password: "pw#1",
		rootPassword: "root$pw",
	},
	mounts: [
		{
			type: "volume",
			volumeName: "main-abc123-data",
			mountPath: "/var/lib/data",
		},
	],
};

const CASES: Record<string, Partial<DatabaseServiceInput>> = {
	postgres: { externalPort: 15432 },
	mysql: { engine: "mysql", dockerImage: "mysql:8" },
	mysqlRoot: {
		engine: "mysql",
		credentials: {
			databaseName: "shop",
			databaseUser: "root",
			password: "x",
			rootPassword: "r",
		},
	},
	mariadb: { engine: "mariadb", externalPort: 13306 },
	mongo: { engine: "mongo", command: "mongod --quiet", args: ["--auth"] },
	mongoReplica: { engine: "mongo", replicaSets: true, externalPort: 27018 },
	mongoReplicaCommand: {
		engine: "mongo",
		replicaSets: true,
		command: "mongod --port 27017 --replSet rs0",
	},
	redis: { engine: "redis", env: "" },
	redisCustom: { engine: "redis", args: ["--appendonly", "yes"] },
	libsql: {
		engine: "libsql",
		externalPort: 18080,
		externalGRPCPort: 15001,
		externalAdminPort: 15000,
		enableNamespaces: true,
	},
	libsqlReplica: {
		engine: "libsql",
		sqldNode: "replica",
		sqldPrimaryUrl: "http://primary:5001",
		command: "sqld --custom",
	},
	libsqlReplicaNoUrl: { engine: "libsql", sqldNode: "replica" },
	noMounts: { mounts: [], stopGracePeriodSwarm: 5 },
};

describe("database service specs", () => {
	for (const [name, over] of Object.entries(CASES)) {
		test(name, () => {
			golden(`spec-${name}`, buildServiceSpec({ ...base, ...over }));
		});
	}
});
