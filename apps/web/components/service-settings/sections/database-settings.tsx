"use client";

import type { ComponentType } from "react";
import { ExternalAccess } from "@/components/dashboard/database/external-access";
import { ShowInternalLibsqlCredentials } from "@/components/dashboard/libsql/general/show-internal-libsql-credentials";
import { ShowInternalMariadbCredentials } from "@/components/dashboard/mariadb/general/show-internal-mariadb-credentials";
import { ShowInternalMongoCredentials } from "@/components/dashboard/mongo/general/show-internal-mongo-credentials";
import { ShowInternalMysqlCredentials } from "@/components/dashboard/mysql/general/show-internal-mysql-credentials";
import { ShowInternalPostgresCredentials } from "@/components/dashboard/postgres/general/show-internal-postgres-credentials";
import { ShowInternalRedisCredentials } from "@/components/dashboard/redis/general/show-internal-redis-credentials";
import type { DatabaseKind } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { SettingsStack } from "../chrome";
import { ServiceDetailsForm } from "./details-form";
import type { SectionProps } from "./registry";

type IdProps = Record<string, string>;
const cast = (component: unknown) => component as ComponentType<IdProps>;

const CREDENTIALS: Record<DatabaseKind, { Internal: ComponentType<IdProps> }> =
	{
		postgres: {
			Internal: cast(ShowInternalPostgresCredentials),
		},
		mysql: {
			Internal: cast(ShowInternalMysqlCredentials),
		},
		mariadb: {
			Internal: cast(ShowInternalMariadbCredentials),
		},
		mongo: {
			Internal: cast(ShowInternalMongoCredentials),
		},
		redis: {
			Internal: cast(ShowInternalRedisCredentials),
		},
		libsql: {
			Internal: cast(ShowInternalLibsqlCredentials),
		},
	};

/** A database's General section: details, public access and credentials.
    Environment, volumes, resources, advanced and danger are their own
    sections in the settings list. */
export function DatabaseSettings(props: SectionProps) {
	const { kind, id } = props;
	const permissions = usePermissions();
	const database = kind as DatabaseKind;
	const { Internal } = CREDENTIALS[database];
	const idProps = { [`${database}Id`]: id };
	const canManage = permissions.service.create;
	return (
		<SettingsStack>
			<ServiceDetailsForm kind={kind} id={id} />
			{canManage ? <ExternalAccess kind={database} id={id} /> : null}
			{canManage ? <Internal {...idProps} /> : null}
		</SettingsStack>
	);
}
