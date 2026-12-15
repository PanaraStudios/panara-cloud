import type { ServiceStatus } from "./service-status";

/** The order a project's services are counted in: what needs a look first. */
export const STATUS_ORDER: ServiceStatus[] = [
	"error",
	"running",
	"done",
	"idle",
];

const SUMMARY_LABEL: Record<ServiceStatus, string> = {
	done: "live",
	running: "deploying",
	error: "failed",
	idle: "not deployed",
};

/** A project's services in a few words: "3 live", "2 of 5 live". */
export function servicesSummary(
	counts: { status: ServiceStatus; count: number }[],
	total: number,
) {
	if (counts.length === 1 && counts[0])
		return `${counts[0].count} ${SUMMARY_LABEL[counts[0].status]}`;
	const live = counts.find((entry) => entry.status === "done")?.count ?? 0;
	return live > 0 ? `${live} of ${total} live` : `${total} services`;
}
