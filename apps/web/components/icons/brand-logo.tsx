import type { CSSProperties } from "react";
import type { IconProps, IconType } from "@/components/glyphs";
import { type BrandSlug, brandIcons } from "@/lib/bundled-icons";
import { cn } from "@/lib/utils";

function luminance(hex: string) {
	const channel = (offset: number) => {
		const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** The brand's colour a step towards white, for a mark that is too dim on
    the dark surface but still reads as its colour there. */
function lighten(hex: string) {
	return Array.from({ length: 3 }, (_, index) => {
		const value = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
		return Math.round(value + (255 - value) * 0.4)
			.toString(16)
			.padStart(2, "0");
	}).join("");
}

/** A brand's Simple Icons mark in the brand's colour. Marks whose colour is
    (near) black follow the text colour instead, dim ones do so on the dark
    theme and pale ones on the light theme, so none disappears into the page.
    A mark between dim and bright (below 3.5:1 on the dark surface, such as
    MySQL's thin blue dolphin) takes a lighter tint of its colour on dark. */
export function brandLogo(slug: BrandSlug): IconType {
	const { hex, path } = brandIcons[slug];
	const light = luminance(hex);
	const pale = light > 0.65;
	const tinted = light >= 0.1 && light < 0.2;
	const vars = {
		...(pale ? { "--brand": `#${hex}` } : {}),
		...(tinted ? { "--brand-dark": `#${lighten(hex)}` } : {}),
	} as CSSProperties;
	return ({ className, ref }: IconProps) => (
		<svg
			ref={ref}
			viewBox="0 0 24 24"
			xmlns="http://www.w3.org/2000/svg"
			aria-hidden="true"
			fill={light < 0.02 || pale ? "currentColor" : `#${hex}`}
			style={pale || tinted ? vars : undefined}
			className={cn(
				"shrink-0",
				light < 0.02 && "text-foreground",
				light >= 0.02 &&
					light < 0.1 &&
					"dark:fill-current dark:text-foreground",
				tinted && "dark:fill-(--brand-dark)",
				pale && "text-foreground dark:text-(--brand)",
				className,
			)}
		>
			<path d={path} />
		</svg>
	);
}

/** A provider whose logo has no cleanly licensed source: the glyph of what it
    is, muted like every other glyph. The provider's name always sits beside
    it. */
export function standInLogo(Glyph: IconType): IconType {
	return ({ className, ref }: IconProps) => (
		<Glyph
			ref={ref}
			className={cn("shrink-0 text-muted-foreground", className)}
		/>
	);
}
