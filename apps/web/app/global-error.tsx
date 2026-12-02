import { RotateCwIcon } from "lucide-react";
import { useEffect } from "react";

import "./globals.css";

export default function GlobalError({
	error,
	reset,
}: {
	error: Error & { digest?: string };
	reset: () => void;
}) {
	useEffect(() => {
		console.error(error);
	}, [error]);

	return (
		<main className="flex min-h-svh flex-col items-center justify-center gap-4 px-6 text-center">
			<h1 className="font-semibold text-xl">Something went wrong.</h1>
			<p className="text-muted-foreground">
				We could not load Panara Cloud. Try again.
			</p>
			<button
				type="button"
				onClick={reset}
				// The app's providers are gone here, so this is a plain button
				// drawn as the kit's secondary pill.
				className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 font-medium text-sm outline-ring focus-visible:outline-2 focus-visible:outline-offset-2 [&_svg]:size-4"
			>
				<RotateCwIcon />
				Try again
			</button>
		</main>
	);
}
