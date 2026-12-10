import { z } from "zod";
import {
	ADDITIONAL_FLAG_ERROR,
	ADDITIONAL_FLAG_REGEX,
} from "./shared/destination.ts";

/* The S3 destination form without its screen: its values, its checks, and
   what create, update and the connection test receive. */

export type DestinationFormValues = {
	name: string;
	provider: string;
	endpoint: string;
	bucket: string;
	region: string;
	accessKeyId: string;
	secretAccessKey: string;
	additionalFlags: { value: string }[];
};

export function destinationDefaults(): DestinationFormValues {
	return {
		name: "",
		provider: "",
		endpoint: "",
		bucket: "",
		region: "",
		accessKeyId: "",
		secretAccessKey: "",
		additionalFlags: [],
	};
}

type StoredDestination = {
	name: string;
	provider?: string | null;
	endpoint: string;
	bucket: string;
	region: string;
	accessKey: string;
	additionalFlags?: string[] | null;
};

/** A saved destination as form values; its secret is never sent back. */
export function destinationValues(
	stored: StoredDestination,
): DestinationFormValues {
	return {
		name: stored.name,
		provider: stored.provider || "",
		endpoint: stored.endpoint,
		bucket: stored.bucket,
		region: stored.region,
		accessKeyId: stored.accessKey,
		secretAccessKey: "",
		additionalFlags: (stored.additionalFlags ?? []).map((value) => ({
			value,
		})),
	};
}

/** The fields the connection test reads. */
export const CONNECTION_FIELDS = [
	"provider",
	"endpoint",
	"bucket",
	"region",
	"accessKeyId",
	"secretAccessKey",
	"additionalFlags",
] as const;

/** Editing, an empty secret keeps the saved one. */
export function destinationSchema(creating: boolean) {
	return z.object({
		name: z.string().min(1, "Enter a name for the destination"),
		provider: z.string().min(1, "Choose the storage provider"),
		endpoint: z
			.string()
			.min(1, "Enter the endpoint, such as https://s3.us-east-1.amazonaws.com"),
		bucket: z.string().min(1, "Enter the bucket name"),
		region: z.string(),
		accessKeyId: z.string().min(1, "Enter the access key ID"),
		secretAccessKey: creating
			? z.string().min(1, "Enter the secret access key")
			: z.string(),
		additionalFlags: z.array(
			z.object({
				value: z
					.string()
					.min(1, "Enter a flag or remove this row")
					.regex(ADDITIONAL_FLAG_REGEX, ADDITIONAL_FLAG_ERROR),
			}),
		),
	});
}

/** What create and update receive; the secret only when one was typed. */
export function destinationFields(values: DestinationFormValues) {
	return {
		provider: values.provider || "",
		accessKey: values.accessKeyId,
		bucket: values.bucket,
		endpoint: values.endpoint,
		name: values.name,
		region: values.region,
		additionalFlags: values.additionalFlags.map((flag) => flag.value),
	};
}

/** The draft the connection test runs on: the values as typed. */
export function destinationDraft(values: DestinationFormValues) {
	return {
		...destinationFields(values),
		name: "Test",
		secretAccessKey: values.secretAccessKey || undefined,
	};
}
