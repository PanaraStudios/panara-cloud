import { z } from "zod";

/** Where a scheduled command runs: inside a service's container, or as a
    script on a host (a server, or the panel's own machine). */
export type ScheduleType = "application" | "compose" | "server" | "panel";

export const isHostSchedule = (type: ScheduleType) =>
	type === "server" || type === "panel";

export const SHELLS = [
	{ value: "bash", label: "Bash" },
	{ value: "sh", label: "Sh" },
] as const;

export type ScheduleFormValues = {
	name: string;
	description: string;
	cronExpression: string;
	shellType: "bash" | "sh";
	command: string;
	enabled: boolean;
	serviceName: string;
	script: string;
	/** Empty is UTC. */
	timezone: string;
	/** Only a new host schedule: the server's id, or "panel". */
	host: string;
};

export function scheduleDefaults(): ScheduleFormValues {
	return {
		name: "",
		description: "",
		cronExpression: "",
		shellType: "bash",
		command: "",
		enabled: true,
		serviceName: "",
		script: "",
		timezone: "",
		host: "",
	};
}

export function scheduleValues(stored: {
	name: string;
	description?: string | null;
	cronExpression: string;
	shellType: "bash" | "sh";
	command: string;
	enabled: boolean;
	script?: string | null;
	timezone?: string | null;
	target: { kind: string; serviceName?: string };
}): ScheduleFormValues {
	return {
		name: stored.name,
		description: stored.description || "",
		cronExpression: stored.cronExpression,
		shellType: stored.shellType,
		command: stored.command,
		enabled: stored.enabled,
		serviceName:
			stored.target.kind === "compose" ? stored.target.serviceName || "" : "",
		script: stored.script || "",
		timezone: stored.timezone || "",
		host: "",
	};
}

/** `pickHost`: a new host schedule whose host is chosen in the form. */
export function scheduleSchema(type: ScheduleType, pickHost = false) {
	return z
		.object({
			name: z.string(),
			description: z.string(),
			cronExpression: z.string(),
			shellType: z.enum(["bash", "sh"]),
			command: z.string(),
			enabled: z.boolean(),
			serviceName: z.string(),
			script: z.string(),
			timezone: z.string(),
			host: z.string(),
		})
		.superRefine((values, ctx) => {
			const issue = (path: string, message: string) =>
				ctx.addIssue({ code: "custom", path: [path], message });
			if (pickHost && !values.host)
				issue("host", "Choose where the script runs");
			if (!values.name) issue("name", "Enter a name for the schedule");
			if (!values.cronExpression)
				issue(
					"cronExpression",
					"Choose when it runs, or enter a cron expression",
				);
			if (type === "compose" && !values.serviceName)
				issue("serviceName", "Choose the service it runs in");
			if (isHostSchedule(type) && !values.script)
				issue("script", "Enter the script to run");
			if (!isHostSchedule(type) && !values.command)
				issue("command", "Enter the command to run");
		});
}

/** The fields create and update take. A host schedule runs its script and
    has no command; a service schedule runs its command and has no script. */
export function scheduleFields(values: ScheduleFormValues, type: ScheduleType) {
	const host = isHostSchedule(type);
	return {
		name: values.name,
		description: values.description || undefined,
		cronExpression: values.cronExpression,
		timezone: values.timezone || undefined,
		shellType: values.shellType,
		command: host ? "" : values.command,
		script: host ? values.script : undefined,
		enabled: values.enabled,
	};
}

/** What a new schedule is attached to. */
export function scheduleTarget(
	type: ScheduleType,
	id: string,
	values: ScheduleFormValues,
) {
	switch (type) {
		case "compose":
			return {
				kind: "compose" as const,
				composeId: id,
				serviceName: values.serviceName,
			};
		case "server":
			return { kind: "server" as const, serverId: id };
		case "panel":
			return { kind: "panel" as const };
		default:
			return { kind: "application" as const, applicationId: id };
	}
}

/** The panel's own machine as a host schedule's target. */
export const PANEL_HOST_ID = "panel";

export const hostScheduleType = (host: string): ScheduleType =>
	host === PANEL_HOST_ID ? "panel" : "server";

/** The host a new host schedule starts on, from `?host=`: the one named
    when the member may schedule on it; with none named, the panel host
    when it is offered, else the only server. A host that isn't offered
    leaves the field empty and says so (`unknown`). */
export function initialScheduleHost(
	requested: string | null,
	offered: readonly string[],
): { host: string; unknown: boolean } {
	if (requested) {
		return offered.includes(requested)
			? { host: requested, unknown: false }
			: { host: "", unknown: true };
	}
	if (offered.includes(PANEL_HOST_ID))
		return { host: PANEL_HOST_ID, unknown: false };
	return {
		host: offered.length === 1 ? (offered[0] ?? "") : "",
		unknown: false,
	};
}
