"use client";

import { useLayoutEffect } from "react";
import type { Season } from "@/lib/seasons";
import { useSeason } from "@/lib/use-season";
import { cn } from "@/lib/utils";
import {
	ChristmasSky,
	ChristmasWindowSnow,
	christmasGround,
} from "./scenes/christmas";

/* The themed header: on a theme's days (lib/seasons.ts) the band takes its
   colours (globals.css, `html[data-season]`) and a small scene plays in
   the band's empty stretch, between the organization and search: things
   that move (the sky) and things that stand (the ground). The scene never
   passes behind a control and never reaches the band's corners. All of it
   is drawn in code, is decoration only (hidden from assistive tech, never
   in the way of a click) and stands still for reduced motion. */

const SKIES: Record<Season, () => React.ReactNode> = {
	christmas: ChristmasSky,
};

/* What falls over everything the band's gradient shows through: the whole
   band and the frame around the sheet (globals.css, `.window-fall`). */
const FALLS: Partial<Record<Season, () => React.ReactNode>> = {
	christmas: ChristmasWindowSnow,
};

/** Tells the page which festival it is, so the band takes its colours, and
    lets the festival's weather fall wherever the band's gradient shows. */
export function HeaderSeason() {
	const { season, shown } = useSeason();
	const active = shown ? season : null;
	useLayoutEffect(() => {
		if (!active) return;
		document.documentElement.dataset.season = active;
		return () => {
			delete document.documentElement.dataset.season;
		};
	}, [active]);
	const Fall = active ? FALLS[active] : undefined;
	if (!Fall) return null;
	return (
		<span aria-hidden className="window-fall">
			<Fall />
		</span>
	);
}

/* What stands on the band's lower edge, as [where along the stretch,
   height in px, how wide the stretch must be before it shows]. */
type Standing = [left: number, height: number, tier: 0 | 1 | 2 | 3 | 4];

const GROUND: Record<
	Season,
	{
		/** What the items stand on: it spans the stretch and ends inside it. */
		floor?: React.ReactNode;
		art: (i: number) => React.ReactNode;
		items: Standing[];
	}
> = {
	christmas: christmasGround,
};

const TIER = [
	"@min-[3rem]:block",
	"@min-[9rem]:block",
	"@min-[17rem]:block",
	"@min-[30rem]:block",
	// Only while the stretch is narrow: stands in for a wider tier's piece.
	"@min-[9rem]:block @min-[17rem]:hidden",
] as const;

/** The festival's scene, staged in the band's one empty stretch: what moves
    (the sky), what the rest stands on (the floor) and as many standing
    pieces as fit. It fades out at both ends of the stretch, so nothing of it
    passes behind a control or reaches the band's corners. Nothing out of
    season, so the band's layout is then untouched. */
export function HeaderGround() {
	const { season, shown } = useSeason();
	if (!shown || !season) return null;
	const Sky = SKIES[season];
	const ground = GROUND[season];
	return (
		<span
			aria-hidden
			className="header-ground @container pointer-events-none relative min-w-0 flex-1 self-stretch"
		>
			<span className="header-stage absolute inset-x-0 top-1/2 isolate block h-(--header-height) -translate-y-1/2 overflow-hidden">
				<span className="header-sky">
					<Sky />
				</span>
				{ground.floor}
				{ground.items.map(([left, height, tier], i) => (
					<span
						key={left}
						className={cn(
							"absolute bottom-0 hidden -translate-x-1/2",
							TIER[tier],
						)}
						style={{ left: `${left}%`, height }}
					>
						{ground.art(i)}
					</span>
				))}
			</span>
		</span>
	);
}
