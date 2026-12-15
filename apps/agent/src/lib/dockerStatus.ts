// The HTTP status of a failed Docker API call, if it has one.
export const dockerStatus = (error: unknown) =>
	(error as { statusCode?: number } | null)?.statusCode;

// For `.catch`: these Docker answers are expected and become `undefined`;
// anything else is rethrown.
export const allowStatus =
	(...statuses: number[]) =>
	(error: unknown): undefined => {
		const status = dockerStatus(error);
		if (status === undefined || !statuses.includes(status)) throw error;
		return undefined;
	};
