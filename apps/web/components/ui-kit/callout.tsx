"use client";

import type * as React from "react";
import { CloseIcon, type IconType } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** What an alert card or a notice is about: violet for news and optional
    steps, amber for something to do soon, red for something broken, green
    for good news. */
export type Tone = "violet" | "success" | "warning" | "danger";

const toneClassName: Record<Tone, string> = {
	violet: "tone-violet",
	success: "tone-success",
	warning: "tone-warning",
	danger: "tone-danger",
};

export const toneClass = (tone: Tone) => toneClassName[tone];

/** The small coloured square that carries the icon of an alert, a setup
    step or a notification. */
export function IconTile({
	icon: Icon,
	tone = "violet",
	size = "default",
	className,
}: {
	icon: IconType;
	tone?: Tone;
	size?: "default" | "lg";
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"tone-tile flex shrink-0 items-center justify-center",
				toneClass(tone),
				size === "lg"
					? "size-12 rounded-2xl [&_svg]:size-6"
					: "size-9 rounded-lg [&_svg]:size-[18px]",
				className,
			)}
		>
			<Icon />
		</span>
	);
}

/** An alert card for the top of a page: what happened or what to do, one or
    two actions, and its icon at the far edge over a wash of its tone. Use it
    for news that concerns the whole page (an update, a setup step); a note
    about one field or one section stays an `AlertBlock`. */
export function Callout({
	tone = "violet",
	icon,
	title,
	description,
	onDismiss,
	className,
	children,
}: {
	tone?: Tone;
	icon: IconType;
	title: React.ReactNode;
	description?: React.ReactNode;
	/** Shows a close button at the top corner. */
	onDismiss?: () => void;
	className?: string;
	/** The actions, under the text. */
	children?: React.ReactNode;
}) {
	return (
		<section
			className={cn(
				"relative overflow-hidden rounded-2xl border border-border bg-card shadow-card",
				toneClass(tone),
				className,
			)}
		>
			<div className="tone-wash flex items-center gap-4 p-4 sm:gap-6 sm:p-5">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<h2 className="text-pretty font-semibold text-[15px] leading-snug">
						{title}
					</h2>
					{description ? (
						<p className="max-w-[68ch] text-pretty text-muted-foreground text-sm">
							{description}
						</p>
					) : null}
					{children ? (
						<div className="mt-2 flex flex-wrap items-center gap-2">
							{children}
						</div>
					) : null}
				</div>
				<IconTile
					icon={icon}
					tone={tone}
					size="lg"
					className={cn("max-sm:hidden", onDismiss ? "mr-9" : null)}
				/>
			</div>
			{onDismiss ? (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Dismiss"
					className="absolute top-2.5 right-2.5"
					onClick={onDismiss}
				>
					<CloseIcon />
				</Button>
			) : null}
		</section>
	);
}
