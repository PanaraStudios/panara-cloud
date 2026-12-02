// Settles with `work`, or rejects once `ms` pass; either way the result is
// handled here, so a late failure of `work` is never an unhandled rejection.
// `work` itself is not stopped: callers that loop check their own flag.
export const withDeadline = <T>(
	work: Promise<T>,
	ms: number,
	timeoutError: () => Error,
): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(timeoutError()), ms);
		work.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
