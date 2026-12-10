import { z } from "zod";
import { VALID_HOSTNAME_REGEX } from "./shared/hostname-validation.ts";

export type CertificateType = "letsencrypt" | "none" | "custom";

export const panelDomainSchema = z
	.object({
		domain: z
			.string()
			.trim()
			.toLowerCase()
			// Empty clears the panel domain and goes back to the IP address.
			.refine(
				(value) => value === "" || VALID_HOSTNAME_REGEX.test(value),
				"Enter a domain such as panel.example.com: letters, digits, hyphens and dots",
			),
		letsEncryptEmail: z.string().trim(),
		https: z.boolean(),
		certificateType: z.enum(["letsencrypt", "none", "custom"]),
	})
	.superRefine((values, ctx) => {
		if (
			values.domain &&
			values.https &&
			values.certificateType === "letsencrypt" &&
			!values.letsEncryptEmail
		) {
			ctx.addIssue({
				code: "custom",
				path: ["letsEncryptEmail"],
				message: "Enter the email Let's Encrypt writes to",
			});
		}
	});

export type PanelDomainValues = z.input<typeof panelDomainSchema>;

type Stored = {
	host?: string | null;
	certificateType?: CertificateType | null;
	letsEncryptEmail?: string | null;
	https?: boolean | null;
};

/** The saved settings as the form's values. `suggestHttps` starts a panel
    without a domain on HTTPS through Let's Encrypt (the first-run setup). */
export function panelDomainValues(
	stored: Stored,
	suggestHttps: boolean,
): PanelDomainValues {
	const suggest = suggestHttps && !stored.host;
	return {
		domain: stored.host || "",
		certificateType: suggest ? "letsencrypt" : stored.certificateType || "none",
		letsEncryptEmail: stored.letsEncryptEmail || "",
		https: suggest || stored.https || false,
	};
}

/** What `infra.webServer.assignDomain` gets. */
export function panelDomainInput(values: z.output<typeof panelDomainSchema>) {
	return {
		host: values.domain || undefined,
		letsEncryptEmail: values.letsEncryptEmail || undefined,
		certificateType: values.certificateType,
		https: values.https,
	};
}
