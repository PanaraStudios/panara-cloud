import { CloudIcon, KeyIcon } from "@/components/glyphs";
import { brandLogo, standInLogo } from "@/components/icons/brand-logo";

export const HashicorpVaultIcon = brandLogo("vault");
export const InfisicalIcon = standInLogo(KeyIcon);
export const AwsIcon = standInLogo(CloudIcon);
export const DopplerIcon = standInLogo(KeyIcon);
export const AzureIcon = standInLogo(CloudIcon);
export const ScalewayIcon = brandLogo("scaleway");
export const PhaseIcon = standInLogo(KeyIcon);

export const vaultProviderIcons = {
	hashicorp: HashicorpVaultIcon,
	infisical: InfisicalIcon,
	aws: AwsIcon,
	"aws-parameter-store": AwsIcon,
	doppler: DopplerIcon,
	azure: AzureIcon,
	scaleway: ScalewayIcon,
	phase: PhaseIcon,
} as const;
