// The backend ended the job under the agent (its deadline, an expired
// lease): whatever the handler still does no longer counts.
export class LeaseLost extends Error {
	constructor() {
		super("Lease lost");
	}
}

// Waits for a job's handler, but not for ever once its lease is gone. An
// abort stops a handler unless it already handed the work to Docker
// (`afterHandoff`), and a command given to Docker may never return. `graceMs`
// after `lose()` the wait ends with LeaseLost: the handler is left to finish
// by itself, nothing it runs is killed, and its worker slot is free again.
export const untilLeaseLost = <T>(work: Promise<T>, graceMs: number) => {
	let timer: NodeJS.Timeout | undefined;
	let abandon!: () => void;
	const lost = new Promise<never>((_, reject) => {
		abandon = () => reject(new LeaseLost());
	});
	// Whichever loses the race settles with nobody waiting for it.
	lost.catch(() => {});
	work.catch(() => {});
	return {
		done: Promise.race([work, lost]).finally(() => clearTimeout(timer)),
		lose: () => {
			timer ??= setTimeout(abandon, graceMs);
		},
	};
};
