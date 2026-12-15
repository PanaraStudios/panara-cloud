import { applicationsHandlers } from "./applications";
import { composeHandlers } from "./compose";
import { coreHandlers } from "./core";
import { databasesHandlers } from "./databases";
import { infraHandlers } from "./infra";
import { liveHandlers } from "./live";
import { platformHandlers } from "./platform";
import { sourcesHandlers } from "./sources";
import type { Claim, JobContext, JobResult } from "./types";

export type JobKind = Claim["spec"]["kind"];
export type Handler = (ctx: JobContext) => Promise<JobResult>;
export type HandlerMap = Record<JobKind, Handler>;

// Every job kind in the backend schema must have a handler; a missing one is
// a type error here.
const handlers: HandlerMap = {
	...coreHandlers,
	...infraHandlers,
	...sourcesHandlers,
	...platformHandlers,
	...applicationsHandlers,
	...composeHandlers,
	...databasesHandlers,
	...liveHandlers,
};

// The job kinds this agent runs, and what it does differently from older
// agents that the panel must know: "compose.snapshots" says a trusted
// compose Start runs the last deploy's snapshot, never the service folder's
// file (packages/backend/convex/compose/agent.ts); "traefik.dashboardAuth"
// says the Traefik dashboard is served behind its password, never by the
// insecure API (packages/backend/convex/infra/traefikDashboard.ts).
export const capabilities = [
	...Object.keys(handlers),
	"compose.snapshots",
	"traefik.dashboardAuth",
];

export const handlerFor = (kind: JobKind): Handler => handlers[kind];
