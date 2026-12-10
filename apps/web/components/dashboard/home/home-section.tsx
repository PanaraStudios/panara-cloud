import type * as React from "react";
import { ArrowRightIcon } from "@/components/glyphs";
import Link from "@/lib/router/link";

/** A titled block on Home: its name, a link to the full page, and one round
    card holding its rows. */
export function HomeSection({
	title,
	href,
	linkLabel,
	children,
}: {
	title: string;
	href: string;
	linkLabel: string;
	children: React.ReactNode;
}) {
	return (
		<section className="flex min-w-0 flex-col gap-3">
			<div className="flex min-h-8 items-center gap-2">
				<h2 className="min-w-0 flex-1 truncate font-semibold text-[15px]">
					{title}
				</h2>
				<Link
					href={href}
					className="inline-flex shrink-0 items-center gap-1 rounded-md text-muted-foreground text-sm outline-hidden transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
				>
					{linkLabel}
					<ArrowRightIcon className="size-3.5" />
				</Link>
			</div>
			<div className="overflow-hidden rounded-2xl border border-border bg-card shadow-card">
				{children}
			</div>
		</section>
	);
}
