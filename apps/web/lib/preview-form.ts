import { z } from "zod";
import type { CertificateType } from "./domain-form.ts";
import {
	INVALID_HOSTNAME_MESSAGE,
	VALID_HOSTNAME_REGEX,
} from "./shared/hostname-validation.ts";

/* The preview deployment forms without their screens: the settings every
   pull request preview gets, and one preview's own domain. */

export type PreviewSettingsValues = {
	enabled: boolean;
	wildcard: string;
	path: string;
	port: string;
	limit: string;
	labels: string[];
	https: boolean;
	certificateType: CertificateType;
	customCertResolver: string;
	requireCollaboratorPermissions: boolean;
	env: string;
	buildArgs: string;
	buildSecrets: string;
};

type StoredPreview = {
	enabled: boolean;
	wildcard?: string | null;
	port?: number | null;
	labels?: string[] | null;
	limit?: number | null;
	https?: boolean | null;
	path?: string | null;
	certificateType?: CertificateType | null;
	customCertResolver?: string | null;
	requireCollaboratorPermissions?: boolean | null;
};

type StoredEnvironment = {
	previewEnv?: string | null;
	previewBuildArgs?: string | null;
	previewBuildSecrets?: string | null;
};

/** The form's values; the same fallbacks the settings had before. */
export function previewSettingsValues(
	preview: StoredPreview,
	environment: StoredEnvironment | null | undefined,
): PreviewSettingsValues {
	return {
		enabled: preview.enabled,
		wildcard: preview.wildcard || "*.sslip.io",
		path: preview.path || "/",
		port: String(preview.port || 3000),
		limit: String(preview.limit || 3),
		labels: preview.labels || [],
		https: preview.https || false,
		certificateType: preview.certificateType || "none",
		customCertResolver: preview.customCertResolver || "",
		requireCollaboratorPermissions:
			preview.requireCollaboratorPermissions ?? true,
		env: environment?.previewEnv || "",
		buildArgs: environment?.previewBuildArgs || "",
		buildSecrets: environment?.previewBuildSecrets || "",
	};
}

const wholeNumber = (value: string) => /^\d+$/.test(value.trim());

export const previewSettingsSchema = z
	.object({
		enabled: z.boolean(),
		wildcard: z.string(),
		path: z.string(),
		port: z.string(),
		limit: z.string(),
		labels: z.array(z.string()),
		https: z.boolean(),
		certificateType: z.enum(["none", "letsencrypt", "custom"]),
		customCertResolver: z.string(),
		requireCollaboratorPermissions: z.boolean(),
		env: z.string(),
		buildArgs: z.string(),
		buildSecrets: z.string(),
	})
	.superRefine((input, ctx) => {
		const port = Number(input.port);
		if (!wholeNumber(input.port) || port < 1 || port > 65535) {
			ctx.addIssue({
				code: "custom",
				path: ["port"],
				message: "Use a port from 1 to 65535",
			});
		}
		if (!wholeNumber(input.limit)) {
			ctx.addIssue({
				code: "custom",
				path: ["limit"],
				message: "Enter how many previews to keep",
			});
		}
		if (input.certificateType === "custom" && !input.customCertResolver) {
			ctx.addIssue({
				code: "custom",
				path: ["customCertResolver"],
				message: "Enter the resolver's name",
			});
		}
	});

/** What `savePreviewSettings` receives. */
export function previewSettingsFields(values: PreviewSettingsValues) {
	return {
		enabled: values.enabled,
		wildcard: values.wildcard,
		port: Number(values.port),
		labels: values.labels,
		limit: Number(values.limit),
		https: values.https,
		path: values.path,
		certificateType: values.certificateType,
		customCertResolver: values.customCertResolver,
		requireCollaboratorPermissions: values.requireCollaboratorPermissions,
	};
}

/** What `saveEnvironment` receives. */
export function previewEnvironmentFields(values: PreviewSettingsValues) {
	return {
		previewEnv: values.env,
		previewBuildArgs: values.buildArgs,
		previewBuildSecrets: values.buildSecrets,
	};
}

/** Adds a label typed by the user; null when there is nothing to add. */
export function addPreviewLabel(list: string[], typed: string) {
	const label = typed.trim();
	return label ? [...list, label] : null;
}

export type PreviewDomainValues = {
	host: string;
	path: string;
	port: string;
	https: boolean;
	/** "custom" only when it was saved that way: this form doesn't offer it. */
	certificateType: "" | CertificateType;
	/** Kept as saved and sent back. */
	customCertResolver: string;
};

type StoredDomain = {
	host: string;
	https: boolean;
	path?: string | null;
	port?: number | null;
	certificateType?: CertificateType | null;
	customCertResolver?: string | null;
};

export function previewDomainValues(
	stored: StoredDomain | null,
): PreviewDomainValues {
	if (!stored) {
		return {
			host: "",
			path: "",
			port: "",
			https: false,
			certificateType: "",
			customCertResolver: "",
		};
	}
	return {
		host: stored.host,
		path: stored.path || "",
		port: stored.port ? String(stored.port) : "",
		https: stored.https,
		certificateType: stored.certificateType || "",
		customCertResolver: stored.customCertResolver || "",
	};
}

export const previewDomainSchema = z
	.object({
		host: z
			.string()
			.min(1, "Enter a hostname, such as pr-12.example.com")
			.refine((value) => value === value.trim(), {
				message: "Remove the spaces before or after the hostname",
			})
			.refine((value) => VALID_HOSTNAME_REGEX.test(value.trim()), {
				message: INVALID_HOSTNAME_MESSAGE,
			}),
		path: z.string(),
		port: z.string().refine(
			(value) => {
				if (value.trim() === "") return true;
				if (!wholeNumber(value)) return false;
				const port = Number(value);
				return port >= 1 && port <= 65535;
			},
			{ message: "Use a port from 1 to 65535" },
		),
		https: z.boolean(),
		certificateType: z.enum(["", "none", "letsencrypt", "custom"]),
		customCertResolver: z.string(),
	})
	.superRefine((input, ctx) => {
		if (input.https && !input.certificateType) {
			ctx.addIssue({
				code: "custom",
				path: ["certificateType"],
				message: "Choose where the certificate comes from",
			});
		}
	});

/** What the domain's create and update receive: empty path and port are
    left out, as before. */
export function previewDomainFields(values: PreviewDomainValues) {
	return {
		host: values.host.trim(),
		path: values.path || undefined,
		port: values.port.trim() ? Number(values.port) : undefined,
		https: values.https,
		certificateType: values.certificateType || ("none" as const),
		customCertResolver: values.customCertResolver || undefined,
	};
}
