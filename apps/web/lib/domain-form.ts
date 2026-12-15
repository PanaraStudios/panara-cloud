import { z } from "zod";
import {
	INVALID_HOSTNAME_MESSAGE,
	VALID_HOSTNAME_REGEX,
} from "./shared/hostname-validation.ts";

/* The domain form without its screen: its values, the checks it makes
   before the backend's own, and what create and update receive. */

export type CertificateType = "none" | "letsencrypt" | "custom";
export type DomainOwnerKind = "application" | "compose";

export type DomainFormValues = {
	domainType: DomainOwnerKind;
	serviceName: string;
	host: string;
	port: string;
	https: boolean;
	certificateType: CertificateType | "";
	customCertResolver: string;
	path: string;
	internalPath: string;
	stripPath: boolean;
	useCustomEntrypoint: boolean;
	customEntrypoint: string;
	middlewares: string[];
};

export function domainDefaults(type: DomainOwnerKind): DomainFormValues {
	return {
		domainType: type,
		serviceName: "",
		host: "",
		port: "",
		https: true,
		certificateType: "letsencrypt",
		customCertResolver: "",
		path: "",
		internalPath: "",
		stripPath: false,
		useCustomEntrypoint: false,
		customEntrypoint: "",
		middlewares: [],
	};
}

type StoredDomain = {
	host: string;
	https: boolean;
	path?: string | null;
	internalPath?: string | null;
	stripPath?: boolean | null;
	port?: number | null;
	customEntrypoint?: string | null;
	certificateType?: string | null;
	customCertResolver?: string | null;
	serviceName?: string | null;
	middlewares?: string[] | null;
};

export function domainValues(
	domain: StoredDomain,
	type: DomainOwnerKind,
): DomainFormValues {
	return {
		domainType: type,
		serviceName: domain.serviceName || "",
		host: domain.host,
		port: domain.port ? String(domain.port) : "",
		https: domain.https,
		certificateType: (domain.certificateType || "") as CertificateType | "",
		customCertResolver: domain.customCertResolver || "",
		path: domain.path || "",
		internalPath: domain.internalPath || "",
		stripPath: domain.stripPath || false,
		useCustomEntrypoint: !!domain.customEntrypoint,
		customEntrypoint: domain.customEntrypoint || "",
		middlewares: domain.middlewares || [],
	};
}

/** Whether anything under "Advanced" differs from what an empty form has,
    so editing such a domain opens that part. */
export function hasAdvancedRouting(values: DomainFormValues) {
	return (
		(values.path !== "" && values.path !== "/") ||
		(values.internalPath !== "" && values.internalPath !== "/") ||
		values.stripPath ||
		values.useCustomEntrypoint ||
		values.middlewares.length > 0
	);
}

/** The fields under "Advanced", for focusing the first error there. */
export const ADVANCED_FIELDS = [
	"path",
	"internalPath",
	"stripPath",
	"customEntrypoint",
	"middlewares",
] as const;

export const domainSchema = z
	.object({
		domainType: z.enum(["application", "compose"]),
		serviceName: z.string(),
		host: z
			.string()
			.min(1, "Enter a hostname, such as app.example.com")
			.refine((value) => value === value.trim(), {
				message: "Remove the spaces before or after the hostname",
			})
			.refine((value) => VALID_HOSTNAME_REGEX.test(value.trim()), {
				message: INVALID_HOSTNAME_MESSAGE,
			}),
		port: z.string().refine(
			(value) => {
				if (value.trim() === "") return true;
				if (!/^\d+$/.test(value.trim())) return false;
				const port = Number(value);
				return port >= 1 && port <= 65535;
			},
			{ message: "Use a port from 1 to 65535" },
		),
		https: z.boolean(),
		certificateType: z.enum(["", "none", "letsencrypt", "custom"]),
		customCertResolver: z.string(),
		path: z.string(),
		internalPath: z.string(),
		stripPath: z.boolean(),
		useCustomEntrypoint: z.boolean(),
		customEntrypoint: z.string(),
		middlewares: z.array(z.string()),
	})
	.superRefine((input, ctx) => {
		if (input.https && !input.certificateType) {
			ctx.addIssue({
				code: "custom",
				path: ["certificateType"],
				message: "Choose where the certificate comes from",
			});
		}
		if (input.certificateType === "custom" && !input.customCertResolver) {
			ctx.addIssue({
				code: "custom",
				path: ["customCertResolver"],
				message: "Enter the resolver's name",
			});
		}
		if (input.domainType === "compose" && !input.serviceName) {
			ctx.addIssue({
				code: "custom",
				path: ["serviceName"],
				message: "Choose the service this domain routes to",
			});
		}
		if (input.stripPath && (!input.path || input.path === "/")) {
			ctx.addIssue({
				code: "custom",
				path: ["stripPath"],
				message: "Set a path other than / to strip it",
			});
		}
		if (
			input.internalPath &&
			input.internalPath !== "/" &&
			!input.internalPath.startsWith("/")
		) {
			ctx.addIssue({
				code: "custom",
				path: ["internalPath"],
				message: "Start the internal path with /",
			});
		}
		if (input.useCustomEntrypoint && !input.customEntrypoint) {
			ctx.addIssue({
				code: "custom",
				path: ["customEntrypoint"],
				message: "Enter the entrypoint's name",
			});
		}
	});

/** What create and update receive. Empty paths and port are left out, so
    the backend's defaults ("/", 3000) apply. */
export function domainFields(values: DomainFormValues) {
	return {
		host: values.host.trim(),
		path: values.path || undefined,
		port: values.port.trim() ? Number(values.port) : undefined,
		https: values.https,
		certificateType: values.certificateType || ("none" as const),
		customCertResolver: values.customCertResolver || undefined,
		customEntrypoint: values.useCustomEntrypoint
			? values.customEntrypoint || undefined
			: undefined,
		internalPath: values.internalPath || undefined,
		stripPath: values.stripPath,
		serviceName: values.serviceName || undefined,
		middlewares: values.middlewares,
	};
}

/** Adds a middleware name typed by the user; null when there is nothing new. */
export function addMiddleware(list: string[], typed: string): string[] | null {
	const name = typed.trim();
	if (!name || list.includes(name)) return null;
	return [...list, name];
}

export const isSslipHost = (host: string) => host.includes("sslip.io");
