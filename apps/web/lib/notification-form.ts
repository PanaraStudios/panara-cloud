import type { api } from "@panara-cloud/backend/api";
import type { FunctionArgs } from "convex/server";
import { z } from "zod";

/* The notification channel form without its screen: its values, the checks
   it makes before the backend's own, and what create, update and the test
   receive. Numbers are typed as text and parsed when the form is sent, so
   an empty box stays empty. */

export const NOTIFICATION_TYPES = [
	"slack",
	"telegram",
	"discord",
	"lark",
	"teams",
	"email",
	"resend",
	"gotify",
	"ntfy",
	"mattermost",
	"pushover",
	"custom",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const EVENT_KEYS = [
	"appDeploy",
	"appBuildError",
	"databaseBackup",
	"panelBackup",
	"volumeBackup",
	"dockerCleanup",
	"panelRestart",
	"serverThreshold",
] as const;

export type EventKey = (typeof EVENT_KEYS)[number];
type Events = Record<EventKey, boolean>;

export type NotificationFormValues = Events & {
	type: NotificationType;
	name: string;
	webhookUrl: string;
	channel: string;
	botToken: string;
	chatId: string;
	messageThreadId: string;
	decoration: boolean;
	smtpServer: string;
	smtpPort: string;
	username: string;
	password: string;
	fromAddress: string;
	toAddresses: { address: string }[];
	apiKey: string;
	serverUrl: string;
	appToken: string;
	priority: string;
	topic: string;
	accessToken: string;
	userKey: string;
	apiToken: string;
	retry: string;
	expire: string;
	endpoint: string;
	headers: { key: string; value: string }[];
};

const NO_EVENTS: Events = {
	appDeploy: false,
	appBuildError: false,
	databaseBackup: false,
	panelBackup: false,
	volumeBackup: false,
	dockerCleanup: false,
	panelRestart: false,
	serverThreshold: false,
};

/** The priority a new channel of this type starts with. */
const DEFAULT_PRIORITY: Partial<Record<NotificationType, string>> = {
	gotify: "5",
	ntfy: "3",
	pushover: "0",
};

/** The fields of one type, empty, with the defaults that type has. */
function typeDefaults(type: NotificationType) {
	return {
		type,
		webhookUrl: "",
		channel: "",
		botToken: "",
		chatId: "",
		messageThreadId: "",
		decoration: true,
		smtpServer: "",
		smtpPort: "",
		username: "",
		password: "",
		fromAddress: "",
		toAddresses: type === "email" || type === "resend" ? [{ address: "" }] : [],
		apiKey: "",
		serverUrl: "",
		appToken: "",
		priority: DEFAULT_PRIORITY[type] ?? "",
		topic: "",
		accessToken: "",
		userKey: "",
		apiToken: "",
		retry: "",
		expire: "",
		endpoint: "",
		headers: [],
	} satisfies Omit<NotificationFormValues, EventKey | "name">;
}

export function notificationDefaults(
	type: NotificationType = "slack",
): NotificationFormValues {
	return { ...NO_EVENTS, name: "", ...typeDefaults(type) };
}

/** Switching the type keeps the name and the events and clears the rest;
    switching back to the saved type brings its saved settings back. */
export function switchType(
	current: NotificationFormValues,
	type: NotificationType,
	stored: NotificationFormValues | null,
): NotificationFormValues {
	const events = Object.fromEntries(
		EVENT_KEYS.map((key) => [key, current[key]]),
	) as Events;
	const fields =
		stored && stored.type === type ? stored : notificationDefaults(type);
	return { ...fields, ...events, name: current.name, type };
}

type StoredChannel =
	| { type: "slack"; channel?: string | null }
	| { type: "telegram"; chatId: string; messageThreadId?: string | null }
	| { type: "discord"; decoration?: boolean | null }
	| {
			type: "email";
			smtpServer: string;
			smtpPort: number;
			username: string;
			fromAddress: string;
			toAddresses: string[];
	  }
	| { type: "resend"; fromAddress: string; toAddresses: string[] }
	| {
			type: "gotify";
			serverUrl: string;
			priority: number;
			decoration?: boolean | null;
	  }
	| { type: "ntfy"; serverUrl: string; topic: string; priority: number }
	| {
			type: "mattermost";
			channel?: string | null;
			username?: string | null;
	  }
	| {
			type: "pushover";
			priority: number;
			retry?: number | null;
			expire?: number | null;
	  }
	| { type: "custom"; endpoint: string }
	| { type: "lark" }
	| { type: "teams" };

export type StoredNotification = {
	name: string;
	events: Partial<Events>;
	channel: StoredChannel;
};

const text = (value: number | null | undefined) =>
	value === null || value === undefined ? "" : String(value);

/** A saved channel as form values. Secrets are never sent back, so their
    fields start empty and an empty one keeps what is saved. */
export function notificationValues(
	stored: StoredNotification,
): NotificationFormValues {
	const channel = stored.channel;
	const events = Object.fromEntries(
		EVENT_KEYS.map((key) => [key, stored.events[key] ?? false]),
	) as Events;
	const values: NotificationFormValues = {
		...notificationDefaults(channel.type),
		...events,
		name: stored.name,
	};
	switch (channel.type) {
		case "slack":
			return { ...values, channel: channel.channel || "" };
		case "telegram":
			return {
				...values,
				chatId: channel.chatId,
				messageThreadId: channel.messageThreadId || "",
			};
		case "discord":
			return { ...values, decoration: channel.decoration ?? true };
		case "email":
			return {
				...values,
				smtpServer: channel.smtpServer,
				smtpPort: text(channel.smtpPort),
				username: channel.username,
				fromAddress: channel.fromAddress,
				toAddresses: channel.toAddresses.map((address) => ({ address })),
			};
		case "resend":
			return {
				...values,
				fromAddress: channel.fromAddress,
				toAddresses: channel.toAddresses.map((address) => ({ address })),
			};
		case "gotify":
			return {
				...values,
				serverUrl: channel.serverUrl,
				priority: text(channel.priority),
				decoration: channel.decoration ?? true,
			};
		case "ntfy":
			return {
				...values,
				serverUrl: channel.serverUrl,
				topic: channel.topic,
				priority: text(channel.priority),
			};
		case "mattermost":
			return {
				...values,
				channel: channel.channel || "",
				username: channel.username || "",
			};
		case "pushover":
			return {
				...values,
				priority: text(channel.priority),
				retry: text(channel.retry),
				expire: text(channel.expire),
			};
		case "custom":
			return { ...values, endpoint: channel.endpoint };
		default:
			return values;
	}
}

/** The secret fields each type has: required creating, and editing when
    the type changes; otherwise empty keeps the saved value. */
const SECRETS: Record<NotificationType, (keyof NotificationFormValues)[]> = {
	slack: ["webhookUrl"],
	telegram: ["botToken"],
	discord: ["webhookUrl"],
	lark: ["webhookUrl"],
	teams: ["webhookUrl"],
	email: ["password"],
	resend: ["apiKey"],
	gotify: ["appToken"],
	ntfy: [],
	mattermost: ["webhookUrl"],
	pushover: ["userKey", "apiToken"],
	custom: [],
};

/** Other fields each type cannot be sent without. */
const REQUIRED: Record<
	NotificationType,
	[keyof NotificationFormValues, string][]
> = {
	slack: [],
	telegram: [["chatId", "Enter the chat ID"]],
	discord: [],
	lark: [],
	teams: [],
	email: [
		["smtpServer", "Enter the SMTP server"],
		["smtpPort", "Enter the SMTP port"],
		["username", "Enter the SMTP username"],
		["fromAddress", "Enter the address mail comes from"],
	],
	resend: [["fromAddress", "Enter the address mail comes from"]],
	gotify: [["serverUrl", "Enter the server URL"]],
	ntfy: [
		["serverUrl", "Enter the server URL"],
		["topic", "Enter the topic"],
	],
	mattermost: [],
	pushover: [],
	custom: [["endpoint", "Enter the webhook URL"]],
};

const SECRET_MESSAGES: Partial<Record<keyof NotificationFormValues, string>> = {
	webhookUrl: "Enter the webhook URL",
	botToken: "Enter the bot token",
	password: "Enter the SMTP password",
	apiKey: "Enter the API key",
	appToken: "Enter the app token",
	userKey: "Enter the user key",
	apiToken: "Enter the API token",
};

/** The fields that make up each type's connection: what the test checks
    and sends, and what clears its result when changed. */
export const CHANNEL_FIELDS = {
	slack: ["webhookUrl", "channel"],
	telegram: ["botToken", "chatId", "messageThreadId"],
	discord: ["webhookUrl", "decoration"],
	lark: ["webhookUrl"],
	teams: ["webhookUrl"],
	email: [
		"smtpServer",
		"smtpPort",
		"username",
		"password",
		"fromAddress",
		"toAddresses",
	],
	resend: ["apiKey", "fromAddress", "toAddresses"],
	gotify: ["serverUrl", "appToken", "priority", "decoration"],
	ntfy: ["serverUrl", "topic", "accessToken", "priority"],
	mattermost: ["webhookUrl", "channel", "username"],
	pushover: ["userKey", "apiToken", "priority", "retry", "expire"],
	custom: ["endpoint", "headers"],
} as const satisfies Record<
	NotificationType,
	readonly (keyof NotificationFormValues)[]
>;

/** Whole numbers in a range, or a message saying which. */
const RANGES: Partial<
	Record<NotificationType, { min: number; max: number; message: string }>
> = {
	gotify: { min: 1, max: 10, message: "Use a priority from 1 to 10" },
	ntfy: { min: 1, max: 5, message: "Use a priority from 1 to 5" },
	pushover: { min: -2, max: 2, message: "Use a priority from -2 to 2" },
};

const whole = (value: string) =>
	/^-?\d+$/.test(value.trim()) ? Number(value) : Number.NaN;

const EMAIL = z.email();

/** The form's checks. `savedType` is the type of the channel being edited:
    for that type an empty secret keeps the saved one. */
export function notificationSchema(savedType?: NotificationType) {
	return z
		.object({
			type: z.enum(NOTIFICATION_TYPES),
			name: z.string(),
			webhookUrl: z.string(),
			channel: z.string(),
			botToken: z.string(),
			chatId: z.string(),
			messageThreadId: z.string(),
			decoration: z.boolean(),
			smtpServer: z.string(),
			smtpPort: z.string(),
			username: z.string(),
			password: z.string(),
			fromAddress: z.string(),
			toAddresses: z.array(z.object({ address: z.string() })),
			apiKey: z.string(),
			serverUrl: z.string(),
			appToken: z.string(),
			priority: z.string(),
			topic: z.string(),
			accessToken: z.string(),
			userKey: z.string(),
			apiToken: z.string(),
			retry: z.string(),
			expire: z.string(),
			endpoint: z.string(),
			headers: z.array(z.object({ key: z.string(), value: z.string() })),
			appDeploy: z.boolean(),
			appBuildError: z.boolean(),
			databaseBackup: z.boolean(),
			panelBackup: z.boolean(),
			volumeBackup: z.boolean(),
			dockerCleanup: z.boolean(),
			panelRestart: z.boolean(),
			serverThreshold: z.boolean(),
		})
		.superRefine((input, ctx) => {
			const issue = (path: (string | number)[], message: string) =>
				ctx.addIssue({ code: "custom", path, message });
			const empty = (key: keyof NotificationFormValues) =>
				String(input[key] ?? "").trim() === "";
			if (!input.name.trim()) issue(["name"], "Enter a name for the channel");
			if (input.type !== savedType) {
				for (const key of SECRETS[input.type]) {
					if (empty(key)) issue([key], SECRET_MESSAGES[key] ?? "Required");
				}
			}
			for (const [key, message] of REQUIRED[input.type]) {
				if (empty(key)) issue([key], message);
			}
			if (input.type === "email" && !empty("smtpPort")) {
				const port = whole(input.smtpPort);
				if (!(port >= 1 && port <= 65535))
					issue(["smtpPort"], "Use a port from 1 to 65535");
			}
			if (input.type === "resend" && !empty("fromAddress")) {
				if (!EMAIL.safeParse(input.fromAddress.trim()).success)
					issue(
						["fromAddress"],
						"Enter an email address, such as ops@example.com",
					);
			}
			if (input.type === "email" || input.type === "resend") {
				if (input.toAddresses.length === 0)
					issue(["toAddresses"], "Add at least one address");
				input.toAddresses.forEach(({ address }, index) => {
					if (!address.trim())
						issue(["toAddresses", index, "address"], "Enter an email address");
					else if (!EMAIL.safeParse(address.trim()).success)
						issue(
							["toAddresses", index, "address"],
							"Enter an email address, such as ops@example.com",
						);
				});
			}
			const range = RANGES[input.type];
			if (range) {
				const priority = whole(input.priority);
				if (!(priority >= range.min && priority <= range.max))
					issue(["priority"], range.message);
			}
			if (input.type === "pushover" && whole(input.priority) === 2) {
				const retry = whole(input.retry);
				const expire = whole(input.expire);
				if (empty("retry"))
					issue(["retry"], "Emergency priority needs a retry interval");
				else if (!(retry >= 30))
					issue(["retry"], "Retry every 30 seconds or more");
				if (empty("expire"))
					issue(["expire"], "Emergency priority needs an expiry");
				else if (!(expire >= 1 && expire <= 10800))
					issue(["expire"], "Use 1 to 10800 seconds (3 hours)");
			}
		});
}

type CreateArgs = FunctionArgs<typeof api.platform.notifications.create>;

/** What create, update and the test receive for these values. */
export function notificationPayload(values: NotificationFormValues): {
	events: CreateArgs["events"];
	channel: CreateArgs["channel"];
	credentials: Record<string, string>;
} {
	const events = Object.fromEntries(
		EVENT_KEYS.map((key) => [key, values[key]]),
	) as Events;
	const toAddresses = values.toAddresses.map(({ address }) => address.trim());
	const priority = Number(values.priority);
	switch (values.type) {
		case "slack":
			return {
				events,
				channel: {
					type: "slack" as const,
					channel: values.channel || undefined,
				},
				credentials: { webhookUrl: values.webhookUrl },
			};
		case "telegram":
			return {
				events,
				channel: {
					type: "telegram" as const,
					chatId: values.chatId,
					messageThreadId: values.messageThreadId || undefined,
				},
				credentials: { botToken: values.botToken },
			};
		case "discord":
			return {
				events,
				channel: { type: "discord" as const, decoration: values.decoration },
				credentials: { webhookUrl: values.webhookUrl },
			};
		case "email":
			return {
				events,
				channel: {
					type: "email" as const,
					smtpServer: values.smtpServer,
					smtpPort: Number(values.smtpPort),
					username: values.username,
					fromAddress: values.fromAddress,
					toAddresses,
				},
				credentials: { password: values.password },
			};
		case "resend":
			return {
				events,
				channel: {
					type: "resend" as const,
					fromAddress: values.fromAddress.trim(),
					toAddresses,
				},
				credentials: { apiKey: values.apiKey },
			};
		case "gotify":
			return {
				events,
				channel: {
					type: "gotify" as const,
					serverUrl: values.serverUrl,
					priority,
					decoration: values.decoration,
				},
				credentials: { appToken: values.appToken },
			};
		case "ntfy":
			return {
				events,
				channel: {
					type: "ntfy" as const,
					serverUrl: values.serverUrl,
					topic: values.topic,
					priority,
				},
				credentials: { accessToken: values.accessToken },
			};
		case "mattermost":
			return {
				events,
				channel: {
					type: "mattermost" as const,
					channel: values.channel || undefined,
					username: values.username || undefined,
				},
				credentials: { webhookUrl: values.webhookUrl },
			};
		case "pushover":
			return {
				events,
				channel: {
					type: "pushover" as const,
					priority,
					retry: priority === 2 ? Number(values.retry) : undefined,
					expire: priority === 2 ? Number(values.expire) : undefined,
				},
				credentials: { userKey: values.userKey, apiToken: values.apiToken },
			};
		case "custom": {
			const headers = Object.fromEntries(
				values.headers
					.filter(({ key }) => key.trim())
					.map(({ key, value }) => [key, value]),
			);
			return {
				events,
				channel: { type: "custom" as const, endpoint: values.endpoint },
				credentials: {
					headers:
						Object.keys(headers).length > 0 ? JSON.stringify(headers) : "",
				},
			};
		}
		case "lark":
			return {
				events,
				channel: { type: "lark" as const },
				credentials: { webhookUrl: values.webhookUrl },
			};
		case "teams":
			return {
				events,
				channel: { type: "teams" as const },
				credentials: { webhookUrl: values.webhookUrl },
			};
	}
}

/** Only the secrets that were typed: editing, an empty one keeps the saved. */
export function typedCredentials(credentials: Record<string, string>) {
	return Object.fromEntries(
		Object.entries(credentials).filter(([, value]) => value.trim() !== ""),
	);
}
