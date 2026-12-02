"use client";

import { HouseIcon, RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	type ErrorBoundaryProps,
	useServerError,
} from "@/hooks/use-server-error";
import Link from "@/lib/router/link";

export default function RootError(props: ErrorBoundaryProps) {
	const retry = useServerError(props);

	return (
		<main className="flex min-h-svh flex-col items-center justify-center gap-4 px-6 text-center">
			<h1 className="font-semibold text-xl">Something went wrong.</h1>
			<p className="text-muted-foreground">
				We hit an error loading this page. Try again, or return to your
				dashboard.
			</p>
			<div className="flex items-center gap-2">
				<Button onClick={retry}>
					<RotateCwIcon />
					Try again
				</Button>
				<Button
					variant="secondary"
					nativeButton={false}
					render={<Link href="/" />}
				>
					<HouseIcon />
					Back to dashboard
				</Button>
			</div>
		</main>
	);
}
