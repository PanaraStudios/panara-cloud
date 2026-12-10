/** Schedules people pick most; "custom" means "type the expression". */
export const CRON_PRESETS = [
	{ label: "Every minute", value: "* * * * *" },
	{ label: "Every hour", value: "0 * * * *" },
	{ label: "Every day at midnight", value: "0 0 * * *" },
	{ label: "Every Sunday at midnight", value: "0 0 * * 0" },
	{ label: "Every month on the 1st at midnight", value: "0 0 1 * *" },
	{ label: "Every 15 minutes", value: "*/15 * * * *" },
	{ label: "Every weekday at midnight", value: "0 0 * * 1-5" },
	{ label: "Custom", value: "custom" },
] as const;

/** The preset an expression is, "custom" for any other, "" while empty. */
export function cronPreset(expression: string): string {
	const value = expression.trim();
	if (!value) return "";
	return (
		CRON_PRESETS.find((preset) => preset.value === value)?.value ?? "custom"
	);
}

const CRON_WORDS: Record<string, string> = {
	"0 0 * * *": "Daily at 00:00",
	"@daily": "Daily",
	"@hourly": "Hourly",
	"@weekly": "Weekly",
	"0 * * * *": "Hourly",
};

const DAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];

/** A friendly line for the common cron shapes; the expression stays below. */
export function cronLabel(cron: string) {
	if (CRON_WORDS[cron]) return CRON_WORDS[cron];
	const [minute, hour, dom, month, dow] = cron.trim().split(/\s+/);
	const at =
		minute && hour && /^\d+$/.test(minute) && /^\d+$/.test(hour)
			? `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`
			: null;
	if (at && dom === "*" && month === "*" && dow === "*")
		return `Daily at ${at}`;
	if (at && dom === "*" && month === "*" && dow && /^\d$/.test(dow)) {
		return `Weekly · ${DAYS[Number(dow) % 7]} ${at}`;
	}
	return "Custom schedule";
}

/** What a schedule field says under itself: when the expression runs, in
    words, or how to write one while it reads as nothing known. */
export function cronHint(cron: string): string {
	const value = cron.trim();
	if (!value) return "Cron format: minute hour day month weekday.";
	const preset = CRON_PRESETS.find((p) => p.value === value);
	if (preset && preset.value !== "custom")
		return `Runs ${lower(preset.label)}.`;
	const label = cronLabel(value);
	if (label !== "Custom schedule") return `Runs ${lower(label)}.`;
	return "Cron format: minute hour day month weekday.";
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
