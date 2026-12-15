import type { JobTarget } from "../handlers/types";
import { LocalHost } from "./local";
import { SshHost } from "./ssh";
import type { Host } from "./types";

export type { ExecOptions, ExecResult, Host } from "./types";
export { HostCommandError } from "./types";

export const connectHost = async (
	target: JobTarget,
	signal?: AbortSignal,
): Promise<Host> =>
	target.type === "local" ? new LocalHost() : SshHost.connect(target, signal);

// "retry": something the hook needs was missing (no sudo, Docker down, a
// container not created yet); it runs again before a later job.
type ConnectHook = (host: Host, serverId: string) => Promise<"done" | "retry">;
let onFirstConnect: ConnectHook | undefined;
export const CONNECT_HOOK_RETRY_MS = 60 * 60_000;
// When the hook is next due per server; Infinity once it is done (or running).
const nextConnectHook = new Map<string, number>();

// Runs once per server per agent process, before the first job on it (e.g.
// rolling the monitoring collector after an upgrade), and at most hourly
// again while it asks for a retry. Failures are the hook's to report; they
// never fail the job.
export const setFirstConnectHook = (hook: ConnectHook) => {
	onFirstConnect = hook;
};

// Ends the wait for `work` when `signal` aborts. The work itself is not
// stopped by this: what it still waits for ends when its host connection is
// closed.
export const untilAborted = <T>(
	signal: AbortSignal | undefined,
	work: () => Promise<T>,
): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new Error("Cancelled"));
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		work()
			.then(resolve, reject)
			.finally(() => signal?.removeEventListener("abort", onAbort));
	});

// Runs `fn` with a connected host and always closes the connection.
export const withHost = async <T>(
	target: JobTarget,
	signal: AbortSignal | undefined,
	fn: (host: Host) => Promise<T>,
): Promise<T> => {
	const host = await connectHost(target, signal);
	const hook = onFirstConnect;
	if (target.type === "ssh" && hook) {
		const id = target.serverId;
		if (Date.now() >= (nextConnectHook.get(id) ?? 0)) {
			nextConnectHook.set(id, Number.POSITIVE_INFINITY);
			// The hook runs on the job's host, which may be a tenant's own
			// server: its answer is not waited for past the job's cancel.
			const outcome = await untilAborted(signal, () => hook(host, id)).catch(
				() => "retry" as const,
			);
			nextConnectHook.set(
				id,
				outcome === "done"
					? Number.POSITIVE_INFINITY
					: Date.now() + CONNECT_HOOK_RETRY_MS,
			);
		}
	}
	try {
		return await fn(host);
	} finally {
		host.close();
	}
};
