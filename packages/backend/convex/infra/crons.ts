import type { Crons } from "convex/server";
import { internal } from "../_generated/api";

export const registerInfraCrons = (crons: Crons) => {
	// Daily Docker cleanup ("50 23 * * *"), in UTC.
	crons.cron(
		"infra: scheduled docker cleanup",
		"50 23 * * *",
		internal.infra.cleanup.enqueueScheduledCleanups,
		{},
	);
	crons.interval(
		"infra: expire one-off op results",
		{ minutes: 30 },
		internal.infra.cleanup.expireOps,
		{},
	);
	// Housekeeping only: an expired token is refused when used.
	crons.interval(
		"infra: expire server connect tokens",
		{ hours: 6 },
		internal.infra.connect.expireTokens,
		{},
	);
	// The registry and PANARA_CLOUD_VERSION_URL live on the agent, and the
	// check shares the panel group's lock with an update, so this only queues
	// the job the agent already runs.
	crons.interval(
		"infra: check for panel updates",
		{ hours: 6 },
		internal.updates.enqueueAutomatic,
		{},
	);
};
