import { z } from "zod";

export type VolumeBackupFormValues = {
	name: string;
	cronExpression: string;
	volumeName: string;
	prefix: string;
	/** Digits, or empty to keep every backup. */
	keepLatestCount: string;
	turnOff: boolean;
	enabled: boolean;
	/** Compose only: the service whose volume is copied. */
	serviceName: string;
	destinationId: string;
};

export function volumeBackupDefaults(): VolumeBackupFormValues {
	return {
		name: "",
		cronExpression: "",
		volumeName: "",
		prefix: "",
		keepLatestCount: "",
		turnOff: false,
		enabled: true,
		serviceName: "",
		destinationId: "",
	};
}

export function volumeBackupValues(stored: {
	name: string;
	cronExpression: string;
	volumeName?: string | null;
	prefix: string;
	keepLatestCount?: number | null;
	turnOff: boolean;
	enabled?: boolean | null;
	serviceName?: string | null;
	destinationId: string;
}): VolumeBackupFormValues {
	return {
		name: stored.name,
		cronExpression: stored.cronExpression,
		volumeName: stored.volumeName || "",
		prefix: stored.prefix,
		keepLatestCount:
			stored.keepLatestCount === null || stored.keepLatestCount === undefined
				? ""
				: String(stored.keepLatestCount),
		turnOff: stored.turnOff,
		enabled: stored.enabled || false,
		serviceName: stored.serviceName || "",
		destinationId: stored.destinationId,
	};
}

const VOLUME_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

/** A Docker volume name: letters, numbers and "._-", not starting with a
    punctuation mark. */
export const volumeNameError = (name: string) =>
	!name
		? "Enter the volume's name"
		: VOLUME_NAME.test(name)
			? null
			: "Use letters, numbers, dots, dashes and underscores, starting with a letter or number";

export function volumeBackupSchema(compose: boolean) {
	return z
		.object({
			name: z.string(),
			cronExpression: z.string(),
			volumeName: z.string(),
			prefix: z.string(),
			keepLatestCount: z.string(),
			turnOff: z.boolean(),
			enabled: z.boolean(),
			serviceName: z.string(),
			destinationId: z.string(),
		})
		.superRefine((values, ctx) => {
			const issue = (path: string, message: string) =>
				ctx.addIssue({ code: "custom", path: [path], message });
			if (!values.name) issue("name", "Enter a name for the backup");
			if (compose && !values.serviceName)
				issue("serviceName", "Choose the service whose volume is copied");
			const volume = volumeNameError(values.volumeName);
			if (volume) issue("volumeName", volume);
			if (!values.destinationId)
				issue("destinationId", "Choose the S3 storage the copies go to");
			const keep = values.keepLatestCount.trim();
			if (keep && (!/^\d+$/.test(keep) || Number(keep) < 1))
				issue(
					"keepLatestCount",
					"Use a whole number from 1, or leave it empty",
				);
			if (!values.cronExpression)
				issue(
					"cronExpression",
					"Choose when it runs, or enter a cron expression",
				);
		});
}

/** The fields create and update take. */
export function volumeBackupFields(values: VolumeBackupFormValues) {
	const keep = values.keepLatestCount.trim();
	return {
		name: values.name,
		volumeName: values.volumeName,
		prefix: values.prefix,
		serviceName: values.serviceName || undefined,
		turnOff: values.turnOff,
		cronExpression: values.cronExpression,
		keepLatestCount: keep ? Number(keep) : undefined,
		enabled: values.enabled,
		destinationId: values.destinationId,
	};
}
