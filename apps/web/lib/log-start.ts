/**
 * Where a log opens. `follow` keeps the newest line in view while lines
 * arrive (a running deployment). `end` opens on the newest line, where a
 * finished run says how it ended. `first-error` opens on the first line
 * logged as an error, highlighted, and falls back to `end` when there is
 * none.
 */
export type LogStart = "follow" | "end" | "first-error";

/** Where a deployment's log opens, from how far the deployment got. */
export function deploymentLogStart(
	status: "queued" | "running" | "succeeded" | "failed" | "cancelled",
): LogStart {
	if (status === "queued" || status === "running") return "follow";
	return status === "failed" ? "first-error" : "end";
}

/** Index (in time order) of the first entry logged as an error, or -1. */
export function firstErrorIndex(
	entries: readonly { kind: string; level: string | null }[],
): number {
	return entries.findIndex(
		(entry) => entry.kind === "entry" && entry.level === "error",
	);
}

/**
 * What a list shows when it opens: the row it highlights (never with its
 * panel open; a row's panel opens on a click or a key) and where it scrolls.
 * `cursor` is the row's index in time order; `scrollTo` is a place in the
 * list as shown, "end" for the newest row (the top or the bottom, by the
 * list's order), or null to leave the list where it is (a following list
 * keeps itself at its newest row).
 */
export interface InitialView {
	cursor: number | null;
	scrollTo: number | "end" | null;
	open: false;
}

export function initialView({
	start,
	count,
	pick,
	toDisplay,
}: {
	start: LogStart;
	count: number;
	/** The row `first-error` opens on, in time order, or -1. */
	pick: number;
	/** Where a row in time order is shown. */
	toDisplay: (chrono: number) => number;
}): InitialView {
	if (start === "follow" || count === 0) {
		return { cursor: null, scrollTo: null, open: false };
	}
	if (start === "first-error" && pick >= 0 && pick < count) {
		return { cursor: pick, scrollTo: toDisplay(pick), open: false };
	}
	return { cursor: null, scrollTo: "end", open: false };
}
