import { InternetIcon } from "@/components/glyphs";
import { brandLogo, standInLogo } from "@/components/icons/brand-logo";

export const CloudflareIcon = brandLogo("cloudflare");
export const Route53Icon = standInLogo(InternetIcon);
export const PorkbunIcon = brandLogo("porkbun");
export const InfomaniakIcon = brandLogo("infomaniak");
export const OvhIcon = brandLogo("ovh");

export const dnsProviderIcons = {
	cloudflare: CloudflareIcon,
	route53: Route53Icon,
	porkbun: PorkbunIcon,
	infomaniak: InfomaniakIcon,
	ovh: OvhIcon,
} as const;
