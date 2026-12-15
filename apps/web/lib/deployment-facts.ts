import { LATE_CANCEL_LABEL } from "./cancel-outcome.ts";
import { relativeTime } from "./time.ts";

export type DeploymentFactKey =
	| "trigger"
	| "when"
	| "duration"
	| "builder"
	| "server"
	| "commit"
	| "branch"
	| "image"
	| "details";

/** One fact in a deployment's summary line. */
export interface DeploymentFact {
	key: DeploymentFactKey;
	text: string;
	/** Shown on hover: the whole value, or the exact time. */
	title?: string;
	/** A value to copy next to it. */
	copy?: string;
	mono?: boolean;
}

export interface DeploymentFactInput {
	status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
	/** What started it: "Manual", "Push", "Rollback". */
	trigger: string;
	createdAt: number;
	startedAt?: number;
	/** How long it ran (or has run so far), already formatted. */
	duration: string | null;
	lateCancel?: boolean;
	builder: string | null;
	server: string;
	commit?: { sha: string };
	branch?: string | null;
	imageRef?: string;
	description?: string;
	now?: number;
	/** Formats the exact time for the hover. */
	formatTime?: (time: number) => string;
}

const durationText = (input: DeploymentFactInput): string | null => {
	const { duration, status } = input;
	if (!duration) return null;
	switch (status) {
		case "failed":
			return `failed after ${duration}`;
		case "cancelled":
			return `cancelled after ${duration}`;
		case "succeeded":
			return `took ${duration}${input.lateCancel ? ` · ${LATE_CANCEL_LABEL}` : ""}`;
		default:
			return `running for ${duration}`;
	}
};

/**
 * The summary line of one deployment, in reading order: what started it,
 * when, how long it took, what built it and where, then what it shipped
 * (commit and branch, or image). Each fact appears once; the status is the
 * badge beside the title, not a fact.
 */
export function deploymentFacts(input: DeploymentFactInput): DeploymentFact[] {
	const facts: DeploymentFact[] = [];
	const at = input.startedAt ?? input.createdAt;
	const format =
		input.formatTime ?? ((time: number) => new Date(time).toLocaleString());
	facts.push({ key: "trigger", text: input.trigger });
	facts.push({
		key: "when",
		text: relativeTime(at, input.now),
		title: format(at),
	});
	const duration = durationText(input);
	if (duration) facts.push({ key: "duration", text: duration });
	if (input.builder) facts.push({ key: "builder", text: input.builder });
	facts.push({ key: "server", text: input.server });
	if (input.commit) {
		facts.push({
			key: "commit",
			text: input.commit.sha.slice(0, 7),
			title: input.commit.sha,
			copy: input.commit.sha,
			mono: true,
		});
		if (input.branch) facts.push({ key: "branch", text: input.branch });
	}
	if (input.imageRef) {
		facts.push({
			key: "image",
			text: input.imageRef,
			title: input.imageRef,
			copy: input.imageRef,
			mono: true,
		});
	}
	if (
		input.description &&
		!input.commit &&
		input.description !== input.imageRef
	) {
		facts.push({
			key: "details",
			text: input.description,
			title: input.description,
			mono: true,
		});
	}
	return facts;
}
