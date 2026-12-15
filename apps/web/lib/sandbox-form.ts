import { z } from "zod";

/** The server option for the machine Panara Cloud runs on. */
export const LOCAL_SANDBOX_SERVER = "local";

const number = (
	value: string,
	{
		min,
		max,
		integer = false,
	}: { min: number; max: number; integer?: boolean },
) => {
	const text = value.trim();
	if (!/^\d+(\.\d+)?$/.test(text)) return false;
	const parsed = Number(text);
	return (
		parsed >= min && parsed <= max && (!integer || Number.isInteger(parsed))
	);
};

const timeoutMinutes = () =>
	z
		.string()
		.refine(
			(value) => number(value, { min: 1, max: 1440 }),
			"Use a number of minutes from 1 to 1440",
		);

export const sandboxSchema = z
	.object({
		name: z.string().max(64, "Use at most 64 characters"),
		source: z.enum(["template", "image"]),
		template: z.string(),
		image: z.string().max(255, "Use at most 255 characters"),
		serverId: z.string(),
		cpu: z
			.string()
			.refine(
				(value) => number(value, { min: 0.1, max: 64 }),
				"Use a number of cores from 0.1 to 64",
			),
		memoryMb: z
			.string()
			.refine(
				(value) => number(value, { min: 64, max: 262_144, integer: true }),
				"Use a whole number of MB from 64 to 262144",
			),
		timeoutMinutes: timeoutMinutes(),
		networkMode: z.enum(["isolated", "internet"]),
		envVars: z.string(),
		runtime: z
			.string()
			.max(64, "Use at most 64 characters")
			.regex(
				/^([a-zA-Z0-9][a-zA-Z0-9_.-]*)?$/,
				"Use the runtime's name as Docker knows it, such as runsc",
			),
	})
	.superRefine((values, ctx) => {
		if (values.source === "template" && !values.template) {
			ctx.addIssue({
				code: "custom",
				path: ["template"],
				message: "Choose a template",
			});
		}
		if (values.source === "image" && !values.image.trim()) {
			ctx.addIssue({
				code: "custom",
				path: ["image"],
				message: "Enter an image, such as alpine:3.20",
			});
		}
	});

export type SandboxFormValues = z.infer<typeof sandboxSchema>;

export function sandboxDefaults(
	serverId: string | undefined,
): SandboxFormValues {
	return {
		name: "",
		source: "template",
		template: "python",
		image: "",
		serverId: serverId ?? LOCAL_SANDBOX_SERVER,
		cpu: "1",
		memoryMb: "512",
		timeoutMinutes: "5",
		networkMode: "isolated",
		envVars: "",
		runtime: "",
	};
}

/** Whether the rarely needed part (runtime, environment) holds anything. */
export const sandboxUsesAdvanced = (
	values: Pick<SandboxFormValues, "runtime" | "envVars">,
) => values.runtime.trim() !== "" || values.envVars.trim() !== "";

/** What `live.sandboxes.create` gets, besides the organization. */
export function sandboxInput<Template extends string>(
	values: SandboxFormValues,
) {
	return {
		name: values.name.trim() || undefined,
		template:
			values.source === "template" ? (values.template as Template) : undefined,
		image: values.source === "image" ? values.image.trim() : undefined,
		serverId:
			values.serverId === LOCAL_SANDBOX_SERVER ? undefined : values.serverId,
		cpu: Number(values.cpu),
		memoryMb: Number(values.memoryMb),
		timeoutMs: sandboxTimeoutMs(values.timeoutMinutes),
		networkMode: values.networkMode,
		envVars: values.envVars.trim() || undefined,
		runtime: values.runtime.trim() || undefined,
	};
}

/** The idle timeout of a running sandbox, changed from its page. */
export const sandboxTimeoutSchema = z.object({ minutes: timeoutMinutes() });

export const sandboxTimeoutMinutes = (timeoutMs: number) =>
	String(Math.max(1, Math.round(timeoutMs / 60_000)));

export const sandboxTimeoutMs = (minutes: string) =>
	Math.round(Number(minutes) * 60_000);
