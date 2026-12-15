import { z } from "zod";

/* The new API key form without its screen: its values, its checks and what
   create receives. Counts are typed as text and parsed when it is sent. */

export const API_KEY_NAME_MAX_LENGTH = 32;

export type ApiKeyFormValues = {
	name: string;
	prefix: string;
	/** Seconds until it expires; "0" never. */
	expiresIn: string;
	organizationId: string;
	rateLimitEnabled: boolean;
	/** Milliseconds, or "" before one is chosen. */
	rateLimitTimeWindow: string;
	rateLimitMax: string;
	remaining: string;
	refillAmount: string;
	/** Milliseconds, or "" for no refill. */
	refillInterval: string;
	sandbox: boolean;
};

export function apiKeyDefaults(organizationId: string): ApiKeyFormValues {
	return {
		name: "",
		prefix: "",
		expiresIn: "0",
		organizationId,
		rateLimitEnabled: false,
		rateLimitTimeWindow: "",
		rateLimitMax: "",
		remaining: "",
		refillAmount: "",
		refillInterval: "",
		sandbox: false,
	};
}

const DAY = 60 * 60 * 24;
const HOUR_MS = 60 * 60 * 1000;

export const EXPIRATION_OPTIONS = [
	{ label: "Never", value: "0" },
	{ label: "1 day", value: String(DAY) },
	{ label: "7 days", value: String(DAY * 7) },
	{ label: "30 days", value: String(DAY * 30) },
	{ label: "90 days", value: String(DAY * 90) },
	{ label: "1 year", value: String(DAY * 365) },
];

export const TIME_WINDOW_OPTIONS = [
	{ label: "1 minute", value: String(60 * 1000) },
	{ label: "5 minutes", value: String(5 * 60 * 1000) },
	{ label: "15 minutes", value: String(15 * 60 * 1000) },
	{ label: "30 minutes", value: String(30 * 60 * 1000) },
	{ label: "1 hour", value: String(HOUR_MS) },
	{ label: "1 day", value: String(24 * HOUR_MS) },
];

export const REFILL_INTERVAL_OPTIONS = [
	{ label: "1 hour", value: String(HOUR_MS) },
	{ label: "6 hours", value: String(6 * HOUR_MS) },
	{ label: "12 hours", value: String(12 * HOUR_MS) },
	{ label: "1 day", value: String(24 * HOUR_MS) },
	{ label: "7 days", value: String(7 * 24 * HOUR_MS) },
	{ label: "30 days", value: String(30 * 24 * HOUR_MS) },
];

/** The fields under "Limits", for opening it on an error there. */
export const LIMIT_FIELDS = [
	"rateLimitEnabled",
	"rateLimitTimeWindow",
	"rateLimitMax",
	"remaining",
	"refillAmount",
	"refillInterval",
] as const;

/** Whether anything under "Limits" is set. */
export function hasLimits(values: ApiKeyFormValues) {
	return (
		values.rateLimitEnabled ||
		values.remaining.trim() !== "" ||
		values.refillAmount.trim() !== "" ||
		values.refillInterval !== ""
	);
}

const count = (value: string) =>
	/^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;

const COUNT_MESSAGE = "Use a whole number above 0";

export const apiKeySchema = z
	.object({
		name: z
			.string()
			.refine((value) => value.trim() !== "", "Enter a name for the key")
			.refine(
				(value) => value.trim().length <= API_KEY_NAME_MAX_LENGTH,
				`Use ${API_KEY_NAME_MAX_LENGTH} characters or fewer`,
			),
		prefix: z
			.string()
			.refine(
				(value) => /^[A-Za-z0-9_-]{0,32}$/.test(value.trim()),
				"Up to 32 letters, digits, underscores or dashes",
			),
		expiresIn: z.string(),
		organizationId: z.string().min(1, "Choose an organization"),
		rateLimitEnabled: z.boolean(),
		rateLimitTimeWindow: z.string(),
		rateLimitMax: z.string(),
		remaining: z.string(),
		refillAmount: z.string(),
		refillInterval: z.string(),
		sandbox: z.boolean(),
	})
	.superRefine((value, ctx) => {
		const issue = (path: keyof ApiKeyFormValues, message: string) =>
			ctx.addIssue({ code: "custom", path: [path], message });
		const positive = (key: "rateLimitMax" | "remaining" | "refillAmount") => {
			const raw = value[key].trim();
			if (raw === "") return false;
			if (!(count(raw) > 0)) {
				issue(key, COUNT_MESSAGE);
				return false;
			}
			return true;
		};
		if (value.rateLimitEnabled) {
			if (!value.rateLimitTimeWindow)
				issue("rateLimitTimeWindow", "Choose a time window");
			if (value.rateLimitMax.trim() === "")
				issue("rateLimitMax", "Enter how many requests the window allows");
			else positive("rateLimitMax");
		}
		positive("remaining");
		const refillAmount = positive("refillAmount");
		const amountTyped = value.refillAmount.trim() !== "";
		if (amountTyped !== !!value.refillInterval) {
			issue(
				amountTyped ? "refillInterval" : "refillAmount",
				"Set both the refill amount and the refill interval",
			);
		}
		if (refillAmount && value.remaining.trim() === "")
			issue("remaining", "Refills need a total request limit");
	});

/** What create receives. `now` is when it is sent. */
export function apiKeyFields(values: ApiKeyFormValues, now: number) {
	const expiresIn = Number(values.expiresIn);
	const rateLimitTimeWindow = Number(values.rateLimitTimeWindow);
	const rateLimitMax = Number(values.rateLimitMax);
	const remaining = Number(values.remaining);
	return {
		name: values.name.trim(),
		organizationId: values.organizationId,
		expiresAt: expiresIn ? now + expiresIn * 1000 : undefined,
		prefix: values.prefix.trim() || undefined,
		rateLimit:
			values.rateLimitEnabled && rateLimitTimeWindow && rateLimitMax
				? { timeWindowMs: rateLimitTimeWindow, max: rateLimitMax }
				: undefined,
		requestLimit: remaining
			? {
					remaining,
					refillAmount: Number(values.refillAmount) || undefined,
					refillIntervalMs: Number(values.refillInterval) || undefined,
				}
			: undefined,
		sandbox: values.sandbox || undefined,
	};
}

/** The line under "Copy your new key": when it expires and its rate limit. */
export function apiKeySummary(values: ApiKeyFormValues, now: number) {
	const expiresIn = Number(values.expiresIn);
	return [
		expiresIn
			? `Expires ${new Date(now + expiresIn * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
			: "Never expires",
		values.rateLimitEnabled && values.rateLimitMax.trim()
			? `${Number(values.rateLimitMax)} requests per window`
			: "No rate limit",
		...(values.sandbox ? ["Sandbox commands"] : []),
	].join(" · ");
}
