/** The themes the header band dresses up for. One for now; a new one adds
    its name here, its days below and its scene in components/shell/scenes. */
export type Season = "christmas";

export const SEASONS: Record<Season, string> = {
	christmas: "Christmas",
};

/** The theme on this day of the viewer's own calendar, if any: Christmas
    for the whole of December. */
export function seasonOn(date: Date): Season | null {
	if (date.getMonth() === 11) return "christmas";
	return null;
}

export function isSeason(value: unknown): value is Season {
	return typeof value === "string" && value in SEASONS;
}
