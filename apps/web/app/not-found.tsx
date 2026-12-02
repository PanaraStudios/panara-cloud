import { HouseIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Metadata } from "@/lib/router";
import Link from "@/lib/router/link";

export const metadata: Metadata = {
	title: "Page not found",
	robots: { index: false, follow: false },
};

export default function NotFound() {
	return (
		<main className="flex min-h-svh flex-col items-center justify-center gap-4 px-6 text-center">
			<h1 className="font-semibold text-xl">Page not found.</h1>
			<p className="text-muted-foreground">
				Check the URL, or return to your dashboard.
			</p>
			<Button nativeButton={false} render={<Link href="/" />}>
				<HouseIcon />
				Back to dashboard
			</Button>
		</main>
	);
}
