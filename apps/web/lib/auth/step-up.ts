import { ConvexError } from "convex/values";

// Must match lib/stepUp.ts and lib/authSecurity.ts in the backend.
export const STEP_UP_REQUIRED = "STEP_UP_REQUIRED";
export const STEP_UP_HEADER = "x-panara-cloud-step-up";
export const ACCOUNT_STEP_UP = "account";

// Where the backend lets a step-up stand in for a fresh sign-in
// (FRESH_SESSION_PATHS in packages/backend/convex/lib/authGuards.ts).
const ACCOUNT_PATHS = [
	"/change-email",
	"/passkey/delete-passkey",
	"/passkey/generate-register-options",
	"/passkey/verify-registration",
	"/list-sessions",
	"/unlink-account",
	"/delete-user",
];

export type StepUpRequest = { scope: string };

type Pending = StepUpRequest & {
	promise: Promise<boolean>;
	resolve: (confirmed: boolean) => void;
};

let pending: Pending | null = null;
const listeners = new Set<(request: StepUpRequest | null) => void>();

const notify = () => {
	for (const listener of listeners) listener(pending);
};

/** Opens the step-up dialog for an organization (or ACCOUNT_STEP_UP);
    resolves true once the identity is confirmed, false when dismissed.
    Concurrent requests for the same scope share one dialog. */
export function requestStepUp(scope: string): Promise<boolean> {
	if (pending?.scope === scope) return pending.promise;
	pending?.resolve(false);
	let resolve: (confirmed: boolean) => void = () => {};
	const promise = new Promise<boolean>((done) => {
		resolve = done;
	});
	pending = { scope, promise, resolve };
	notify();
	return promise;
}

export function finishStepUp(confirmed: boolean) {
	const current = pending;
	pending = null;
	current?.resolve(confirmed);
	notify();
}

export function subscribeStepUp(
	listener: (request: StepUpRequest | null) => void,
): () => void {
	listeners.add(listener);
	listener(pending);
	return () => {
		listeners.delete(listener);
	};
}

/** The organization a refused Convex call needs a step-up for. */
export function stepUpScopeOf(error: unknown): string | null {
	if (!(error instanceof ConvexError)) return null;
	const data = error.data as { code?: unknown; organizationId?: unknown };
	return data &&
		typeof data === "object" &&
		data.code === STEP_UP_REQUIRED &&
		typeof data.organizationId === "string"
		? data.organizationId
		: null;
}

/** Runs `call`; when the backend asks for a step-up, asks the user and
    runs it once more. A dismissed dialog rethrows the refusal. */
export async function withStepUp<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		const scope = stepUpScopeOf(error);
		if (!scope || !(await requestStepUp(scope))) throw error;
		return await call();
	}
}

type Fetch = (
	input: RequestInfo | URL,
	init?: RequestInit,
) => Promise<Response>;

const pathOf = (input: RequestInfo | URL) => {
	const url =
		typeof input === "string"
			? input
			: input instanceof URL
				? input.href
				: input.url;
	return new URL(url, "http://localhost").pathname;
};

/** Which step-up a refused auth request needs, from its response. */
export async function authStepUpScope(
	input: RequestInfo | URL,
	response: Response,
): Promise<string | null> {
	if (response.status !== 403) return null;
	const body = (await response
		.clone()
		.json()
		.catch(() => null)) as { code?: unknown; organizationId?: unknown } | null;
	if (
		body?.code === STEP_UP_REQUIRED &&
		typeof body.organizationId === "string"
	) {
		return body.organizationId;
	}
	if (
		body?.code === "SESSION_NOT_FRESH" &&
		ACCOUNT_PATHS.some((path) => pathOf(input).endsWith(path))
	) {
		return ACCOUNT_STEP_UP;
	}
	return null;
}

/** The auth client's fetch: a request the backend refuses for want of a
    step-up is sent again once the user confirmed. Auth request bodies are
    strings, so they can be sent twice. */
export const stepUpFetch =
	(base: Fetch): Fetch =>
	async (input, init) => {
		const response = await base(input, init);
		const scope = await authStepUpScope(input, response);
		if (!scope || !(await requestStepUp(scope))) return response;
		return await base(input, init);
	};

type Callable = (...args: never[]) => Promise<unknown>;

/** Makes the Convex client's mutations and actions ask for a step-up and
    retry, so every `useMutation` and `useAction` gets it. */
export function retryAfterStepUp<
	C extends { mutation: Callable; action: Callable },
>(client: C): C {
	const mutation = client.mutation.bind(client) as Callable;
	const action = client.action.bind(client) as Callable;
	client.mutation = ((...args: never[]) =>
		withStepUp(() => mutation(...args))) as C["mutation"];
	client.action = ((...args: never[]) =>
		withStepUp(() => action(...args))) as C["action"];
	return client;
}
