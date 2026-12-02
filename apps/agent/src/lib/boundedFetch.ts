// fetch for calls to the outside world made while a job holds a lock (the
// update check holds the panel group, which Update, Reload and the port
// toggle wait behind): each request has its own timeout, all of them stop at
// an optional deadline, and a response body larger than the cap is cut off
// instead of read into memory. A stalled server ends with a plain error
// even when the fetch underneath ignores its signal.

type Fetch = typeof fetch;

export class ResponseTooLargeError extends Error {}

export type FetchBounds = {
	timeoutMs: number;
	maxBytes: number;
	deadline?: AbortSignal;
	deadlineMessage?: string;
};

const hostOf = (input: Parameters<Fetch>[0]) => {
	try {
		return new URL(input instanceof Request ? input.url : String(input)).host;
	} catch {
		return "The server";
	}
};

const seconds = (ms: number) => `${Number((ms / 1000).toFixed(2))} s`;

// Rejects with the signal's reason as soon as it aborts, whether or not the
// promise ever settles.
const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal) =>
	new Promise<T>((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason);
			return;
		}
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", abort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", abort);
				reject(error);
			},
		);
	});

// Statuses whose Response cannot carry a body.
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

export const boundedFetch =
	(fetchFn: Fetch, bounds: FetchBounds): Fetch =>
	async (input, init) => {
		const host = hostOf(input);
		const timeout = AbortSignal.timeout(bounds.timeoutMs);
		const signal = AbortSignal.any(
			[timeout, bounds.deadline, init?.signal ?? undefined].filter(
				(s): s is AbortSignal => s !== undefined,
			),
		);
		const explain = (error: unknown) => {
			if (error instanceof ResponseTooLargeError) return error;
			if (bounds.deadline?.aborted) {
				return new Error(bounds.deadlineMessage ?? "The request took too long");
			}
			if (timeout.aborted) {
				return new Error(
					`${host} did not answer within ${seconds(bounds.timeoutMs)}`,
				);
			}
			return error;
		};
		const tooLarge = () =>
			new ResponseTooLargeError(
				`${host} sent more than ${bounds.maxBytes} bytes; stopped reading`,
			);
		let response: Response;
		try {
			response = await untilAborted(
				fetchFn(input, { ...init, signal }),
				signal,
			);
		} catch (error) {
			throw explain(error);
		}
		const length = Number(response.headers.get("content-length") ?? "");
		if (Number.isFinite(length) && length > bounds.maxBytes) {
			await response.body?.cancel().catch(() => {});
			throw tooLarge();
		}
		if (!response.body || NULL_BODY.has(response.status)) return response;
		const reader = response.body.getReader();
		let bytes = 0;
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				try {
					const { value, done } = await untilAborted(reader.read(), signal);
					if (done) {
						controller.close();
						return;
					}
					bytes += value.byteLength;
					if (bytes > bounds.maxBytes) throw tooLarge();
					controller.enqueue(value);
				} catch (error) {
					reader.cancel().catch(() => {});
					controller.error(explain(error));
				}
			},
			cancel(reason) {
				return reader.cancel(reason);
			},
		});
		const limited = new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
		Object.defineProperty(limited, "url", { value: response.url });
		return limited;
	};
