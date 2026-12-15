"use client";

import type { ComponentType } from "react";
import {
	BlockedIcon,
	BroadcastIcon,
	ContainerIcon,
	type IconType,
	IpAddressIcon,
	LinkIcon,
	ManagerIcon,
	MeshIcon,
	NetworkIcon,
	ServerIcon,
	TransferIcon,
	WorkerIcon,
} from "@/components/glyphs";
import { brandLogo } from "@/components/icons/brand-logo";
import {
	DockerIcon,
	GiteaIcon,
	GitlabIcon,
	LibsqlIcon,
	MariadbIcon,
	MongodbIcon,
	MysqlIcon,
	PostgresqlIcon,
	RedisIcon,
} from "@/components/icons/data-tools-icons";
import { LogoMark } from "@/components/logo";
import { cn } from "@/lib/utils";

type IconComponent = ComponentType<{ className?: string }>;

export const TraefikIcon = brandLogo("traefikproxy");
export const DockerMark: IconType = DockerIcon;
export const PanelMark: IconType = ({ className }) => (
	<LogoMark decorative className={cn("shrink-0", className)} />
);

const IMAGE_BRANDS: [RegExp, IconType][] = [
	[
		/^(postgres|postgresql|postgis|pgvector|timescaledb|pgbouncer)\b/,
		PostgresqlIcon,
	],
	[/^mysql\b/, MysqlIcon],
	[/^mariadb\b/, MariadbIcon],
	[/^mongo(db)?\b/, MongodbIcon],
	[/^redis\b/, RedisIcon],
	[/^(libsql|sqld)\b/, LibsqlIcon],
	[/^traefik\b/, TraefikIcon],
	[/^panara-cloud\b/, PanelMark],
	[/^nginx\b/, brandLogo("nginx")],
	[/^caddy\b/, brandLogo("caddy")],
	[/^(httpd|apache2?)$/, brandLogo("apache")],
	[/^node$/, brandLogo("nodedotjs")],
	[/^bun$/, brandLogo("bun")],
	[/^deno$/, brandLogo("deno")],
	[/^python$/, brandLogo("python")],
	[/^(golang|go)$/, brandLogo("go")],
	[/^elixir$/, brandLogo("elixir")],
	[/^(openjdk|eclipse-temurin|amazoncorretto)\b/, brandLogo("openjdk")],
	[/^alpine$/, brandLogo("alpinelinux")],
	[/^ubuntu$/, brandLogo("ubuntu")],
	[/^centos$/, brandLogo("centos")],
	[/^grafana\b/, brandLogo("grafana")],
	[/^prometheus\b/, brandLogo("prometheus")],
	[/^minio\b/, brandLogo("minio")],
	[/^rabbitmq\b/, brandLogo("rabbitmq")],
	[/^elasticsearch\b/, brandLogo("elasticsearch")],
	[/^opensearch\b/, brandLogo("opensearch")],
	[/^clickhouse\b/, brandLogo("clickhouse")],
	[/^influxdb\b/, brandLogo("influxdb")],
	[/^cassandra\b/, brandLogo("apachecassandra")],
	[/^(cp-)?kafka\b/, brandLogo("apachekafka")],
	[/^neo4j\b/, brandLogo("neo4j")],
	[/^cockroach(db)?\b/, brandLogo("cockroachlabs")],
	[/^couchbase\b/, brandLogo("couchbase")],
	[/^wordpress\b/, brandLogo("wordpress")],
	[/^ghost\b/, brandLogo("ghost")],
	[/^strapi\b/, brandLogo("strapi")],
	[/^directus\b/, brandLogo("directus")],
	[/^pocketbase\b/, brandLogo("pocketbase")],
	[/^appwrite\b/, brandLogo("appwrite")],
	[/^vault\b/, brandLogo("vault")],
	[/^sentry\b/, brandLogo("sentry")],
	[/^gitea\b/, GiteaIcon],
	[/^gitlab\b/, GitlabIcon],
	[/^(docker|registry|buildkit)\b/, DockerMark],
];

/** The well-known product an image is, from its name:
    `ghcr.io/acme/postgres:16@sha256:…` → PostgreSQL. Only the start of the
    last path segment counts (`acme/api-redis-worker` stays unbranded), and
    runtimes must match whole (`node-exporter` isn't Node.js). */
export function imageBrandIcon(
	image: string | null | undefined,
): IconType | null {
	if (!image) return null;
	const path = (image.split("@")[0] ?? "").toLowerCase();
	const lastSlash = path.lastIndexOf("/");
	const lastColon = path.lastIndexOf(":");
	const name = path.slice(
		lastSlash + 1,
		lastColon > lastSlash ? lastColon : undefined,
	);
	if (!name) return null;
	return IMAGE_BRANDS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** The hairline tile a row's one mark sits in. */
export function MarkTile({
	icon: Icon,
	muted,
	className,
}: {
	icon: IconComponent;
	/** Dim the mark of a row that is itself dimmed (system, built-in). */
	muted?: boolean;
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground",
				muted && "opacity-70",
				className,
			)}
		>
			<Icon className="size-[18px]" />
		</span>
	);
}

/** A container's or image's mark: the product's logo when the image name
    gives it away, the panel's mark for Panara Cloud's own containers, else
    the concept glyph. */
export function ImageMark({
	image,
	fallback = ContainerIcon,
	system,
	muted,
}: {
	image: string | null | undefined;
	fallback?: IconType;
	system?: boolean;
	muted?: boolean;
}) {
	return (
		<MarkTile
			icon={imageBrandIcon(image) ?? (system ? PanelMark : fallback)}
			muted={muted}
		/>
	);
}

/** The same lookup, without the tile, for a line of text. */
export function ImageGlyph({
	image,
	fallback = ContainerIcon,
	system,
	className,
}: {
	image: string | null | undefined;
	fallback?: IconType;
	system?: boolean;
	className?: string;
}) {
	const Icon = imageBrandIcon(image) ?? (system ? PanelMark : fallback);
	return (
		<Icon
			aria-hidden="true"
			className={cn("size-4 shrink-0 text-muted-foreground", className)}
		/>
	);
}

export function networkDriverIcon(driver: string): IconType {
	switch (driver) {
		case "bridge":
			return LinkIcon;
		case "overlay":
			return MeshIcon;
		case "host":
			return ServerIcon;
		case "macvlan":
		case "ipvlan":
			return IpAddressIcon;
		case "null":
		case "none":
			return BlockedIcon;
		default:
			return NetworkIcon;
	}
}

export const protocolIcon = (protocol: string): IconType =>
	protocol === "tcp"
		? TransferIcon
		: protocol === "udp"
			? BroadcastIcon
			: NetworkIcon;

export const swarmRoleIcon = (role: string): IconType =>
	role === "manager" ? ManagerIcon : WorkerIcon;

/** A small glyph before the value of a type column (driver, role). */
export function TypeLabel({
	icon: Icon,
	children,
	className,
}: {
	icon: IconComponent;
	children: React.ReactNode;
	className?: string;
}) {
	return (
		<span className={cn("inline-flex items-center gap-2", className)}>
			<Icon className="size-4 shrink-0 text-muted-foreground" />
			{children}
		</span>
	);
}
