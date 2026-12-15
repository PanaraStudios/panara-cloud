import { z } from "zod";

const ipOrCidr = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

const wholeNumber =
	(min: number, max: number) =>
	(value: string): boolean => {
		const text = value.trim();
		if (!/^\d+$/.test(text)) return false;
		const parsed = Number(text);
		return parsed >= min && parsed <= max;
	};

const entries = (value: string) => value.split(/\s+/).filter(Boolean);

export const fail2banSchema = z
	.object({
		permanentBan: z.enum(["temporary", "permanent"]),
		bantimeMinutes: z.string(),
		findtimeMinutes: z
			.string()
			.refine(
				wholeNumber(1, 1440),
				"Use a whole number of minutes from 1 to 1440",
			),
		maxretry: z
			.string()
			.refine(wholeNumber(1, 100), "Use a whole number from 1 to 100"),
		ignoreip: z
			.string()
			.refine(
				(value) => entries(value).every((ip) => ipOrCidr.safeParse(ip).success),
				"Enter one IP address or CIDR range per line, such as 203.0.113.10 or 198.51.100.0/24",
			),
	})
	.superRefine((values, ctx) => {
		if (
			values.permanentBan === "temporary" &&
			!wholeNumber(1, 525_600)(values.bantimeMinutes)
		) {
			ctx.addIssue({
				code: "custom",
				path: ["bantimeMinutes"],
				message: "Use a whole number of minutes from 1 to 525600 (a year)",
			});
		}
	});

export type Fail2banFormValues = z.infer<typeof fail2banSchema>;

export type Fail2banConfig = {
	bantime: number;
	findtime: number;
	maxretry: number;
	ignoreip: string[];
};

/** The form's values from what the server reports. The panel's own
    addresses are always allowed, so they are left out of the list. */
export function fail2banValues(
	config: Partial<Fail2banConfig> | undefined,
	panelIps: string[] = [],
): Fail2banFormValues {
	const bantime = config?.bantime ?? 3600;
	const permanent = bantime === -1;
	return {
		permanentBan: permanent ? "permanent" : "temporary",
		bantimeMinutes: String(permanent ? 60 : Math.round(bantime / 60)),
		findtimeMinutes: String(Math.round((config?.findtime ?? 600) / 60)),
		maxretry: String(config?.maxretry ?? 5),
		ignoreip: (config?.ignoreip ?? [])
			.filter((ip) => !panelIps.includes(ip))
			.join("\n"),
	};
}

/** The `configureFail2ban` config: seconds, -1 for a permanent ban. */
export function fail2banConfig(values: Fail2banFormValues): Fail2banConfig {
	return {
		bantime:
			values.permanentBan === "permanent"
				? -1
				: Number(values.bantimeMinutes) * 60,
		findtime: Number(values.findtimeMinutes) * 60,
		maxretry: Number(values.maxretry),
		ignoreip: entries(values.ignoreip),
	};
}
