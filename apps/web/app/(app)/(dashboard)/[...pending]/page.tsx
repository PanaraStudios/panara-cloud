import { HomeIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui-kit/primitives";
import type { Metadata } from "@/lib/router";
import Link from "@/lib/router/link";

export const metadata: Metadata = { title: "Page not found" };

// Any address inside the app that no screen answers.
export default function PendingScreen() {
	return (
		<div className="flex w-full flex-col gap-6">
			<PageHeader
				title="Page not found"
				description="Nothing lives at this address. Check it, or go back home."
			/>
			<div>
				<Button
					variant="outline"
					nativeButton={false}
					render={<Link href="/" />}
				>
					<HomeIcon />
					Back home
				</Button>
			</div>
		</div>
	);
}
