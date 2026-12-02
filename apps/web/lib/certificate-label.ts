// Shown wherever the stored certificate type "custom" is offered or listed.
// The stored value stays "custom".
export const CUSTOM_RESOLVER_OPTION = "Custom Resolver";
export const RESOLVER_NAME_LABEL = "Resolver name";
export const RESOLVER_NAME_PLACEHOLDER = "cloudflare";

export const httpsCertificateLabel = (certificateType: string | undefined) => {
	if (certificateType === "letsencrypt") return "Let's Encrypt";
	if (certificateType === "custom") return CUSTOM_RESOLVER_OPTION;
	return "On";
};
