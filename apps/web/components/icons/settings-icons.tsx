"use client";

import type { ComponentType } from "react";
import { ArchiveIcon, PackageIcon } from "@/components/glyphs";
import { brandLogo } from "@/components/icons/brand-logo";
import {
	DockerIcon,
	GiteaIcon,
	GithubIcon,
	GitlabIcon,
} from "@/components/icons/data-tools-icons";
import { CloudflareIcon } from "@/components/icons/dns-provider-icons";
import {
	AwsIcon,
	AzureIcon,
	ScalewayIcon,
} from "@/components/icons/vault-provider-icons";
import { cn } from "@/lib/utils";

interface Props {
	className?: string;
}

type Mark = ComponentType<Props>;

export const GoogleIcon = brandLogo("google");
export const DigitalOceanIcon = brandLogo("digitalocean");
export const HetznerIcon = brandLogo("hetzner");

/** opensend.cc's @ mark, re-drawn from its own logo component. */
export const OpensendIcon = ({ className }: Props) => (
	<svg
		viewBox="0 0 32 32"
		fill="none"
		stroke="currentColor"
		strokeWidth="2.7"
		strokeLinecap="round"
		strokeLinejoin="round"
		xmlns="http://www.w3.org/2000/svg"
		aria-hidden="true"
		className={className}
	>
		<circle cx="15.15" cy="14.2" r="3.65" />
		<path d="M18.8 10.5V18.15C18.8 21.55 16.55 24.35 12.85 24.35C7.85 24.35 5.15 20.35 5.15 14.7C5.15 8.85 9.45 4.7 15.35 4.7C21.25 4.7 25.5 9 25.5 15.1C25.5 17.85 24.35 20.05 22.15 21.35" />
	</svg>
);

/** A recognised product's logo, or the concept's glyph when it is unknown
    (`generic`), which is drawn muted like every other glyph. */
export type Brand = { Icon: Mark; generic?: boolean };

const hostOf = (value?: string | null) => {
	const raw = (value ?? "").trim().toLowerCase();
	if (!raw) return "";
	try {
		return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname;
	} catch {
		return raw.replace(/^[a-z]+:\/\//, "").split(/[/:]/)[0] ?? "";
	}
};

type HostRule = [domains: string[], Icon: Mark];

const byHost = (host: string, rules: HostRule[]) =>
	host
		? rules.find(([domains]) =>
				domains.some(
					(domain) => host === domain || host.endsWith(`.${domain}`),
				),
			)?.[1]
		: undefined;

const REGISTRY_HOSTS: HostRule[] = [
	[["docker.io", "docker.com"], DockerIcon],
	[["ghcr.io"], GithubIcon],
	[["gitlab.com"], GitlabIcon],
	[["amazonaws.com", "ecr.aws"], AwsIcon],
	[["gcr.io", "pkg.dev"], GoogleIcon],
	[["azurecr.io"], AzureIcon],
	[["digitalocean.com"], DigitalOceanIcon],
	[["scw.cloud"], ScalewayIcon],
];

/** The registry behind a host such as `ghcr.io`; empty means Docker Hub. */
export function registryBrand(registryUrl?: string | null): Brand {
	const host = hostOf(registryUrl);
	if (!host) return { Icon: DockerIcon };
	const Icon =
		byHost(host, REGISTRY_HOSTS) ??
		(host.includes("gitlab")
			? GitlabIcon
			: host.includes("gitea")
				? GiteaIcon
				: undefined);
	return Icon ? { Icon } : { Icon: PackageIcon, generic: true };
}

const S3_HOSTS: HostRule[] = [
	[["amazonaws.com"], AwsIcon],
	[["cloudflarestorage.com", "r2.dev"], CloudflareIcon],
	[["digitaloceanspaces.com"], DigitalOceanIcon],
	[["googleapis.com"], GoogleIcon],
	[["scw.cloud"], ScalewayIcon],
	[["your-objectstorage.com"], HetznerIcon],
];

const S3_PROVIDERS: Record<string, Mark> = {
	AWS: AwsIcon,
	Cloudflare: CloudflareIcon,
	DigitalOcean: DigitalOceanIcon,
	GCS: GoogleIcon,
	Scaleway: ScalewayIcon,
};

/** The storage provider behind a destination: its endpoint host says more
    than the provider picked in the form ("Other" covers many), so it wins. */
export function s3Brand(
	provider?: string | null,
	endpoint?: string | null,
): Brand {
	const Icon =
		byHost(hostOf(endpoint), S3_HOSTS) ??
		(provider ? S3_PROVIDERS[provider] : undefined);
	return Icon ? { Icon } : { Icon: ArchiveIcon, generic: true };
}

/** A brand at text size, for select options and tabs. */
export function BrandIcon({
	brand,
	className,
}: {
	brand: Brand;
	className?: string;
}) {
	return (
		<span aria-hidden="true" className="inline-flex shrink-0">
			<brand.Icon
				className={cn(
					"size-4",
					brand.generic && "text-muted-foreground",
					className,
				)}
			/>
		</span>
	);
}

/** The one mark of a list row: a logo (or, with `glyph`, a muted
    icon) in a 28px hairline tile, before the row's name. */
export function LogoTile({
	glyph,
	className,
	children,
}: {
	glyph?: boolean;
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"flex size-7 shrink-0 items-center justify-center rounded-md border border-border",
				glyph ? "text-muted-foreground [&_svg]:size-4" : "[&_svg]:size-[18px]",
				className,
			)}
		>
			{children}
		</span>
	);
}

export function BrandTile({ brand }: { brand: Brand }) {
	return (
		<LogoTile glyph={brand.generic}>
			<brand.Icon />
		</LogoTile>
	);
}
