import { cn } from "@/lib/utils";

export type LogoVariant = "full" | "mark";
export type LogoTheme = "auto" | "light" | "dark";

export type LogoProps = {
	className?: string;
	/** `full` is the mark + "Panara Cloud" lockup. `mark` is the mark alone. */
	variant?: LogoVariant;
	/** `auto` follows the page ink via `currentColor`. `light` / `dark` force
	    ink for a known background. */
	theme?: LogoTheme;
};

const themeClass = {
	auto: "text-foreground",
	light: "text-black",
	dark: "text-white",
} as const;

/* The Panara Studio mark: four arms turning about the centre. It is
   monochrome only (the studio's rule), in the ink of whatever it sits on;
   the violet belongs to the app icon's tile, never to the mark. */
export const LOGO_MARK_VIEWBOX = "21 22 99 99";
export const LOGO_MARK_PATHS = [
	"M67.5772 51.6908V22H55.9065V48.6163C55.8907 48.6216 55.9012 48.6216 55.8801 48.6268L38.5139 31.2553L30.2606 39.5086L47.2999 56.5479C47.2313 56.7167 47.226 56.7325 47.1522 56.9012H21V68.5719H50.6908C53.3857 68.5719 55.9751 67.5013 57.8789 65.5923L64.5923 58.8789C66.5066 56.9751 67.5772 54.3857 67.5772 51.6908Z",
	"M73.4099 51.6908V22H85.0806V48.6163C85.0964 48.6216 85.0858 48.6216 85.1069 48.6268L102.478 31.2553L110.732 39.5086L93.3603 56.8801C93.3655 56.896 93.3655 56.8854 93.3708 56.9065H119.987V68.5772H90.2962C87.6014 68.5772 85.012 67.5066 83.1082 65.5975L76.3948 58.8841C74.4805 56.9751 73.4099 54.3857 73.4099 51.6908Z",
	"M73.4099 91.2848V120.976H85.0806V94.8234C85.2493 94.7549 85.2652 94.7496 85.4339 94.6757L102.473 111.715L110.726 103.462L93.6872 86.4224C93.7558 86.2537 93.7611 86.2379 93.8349 86.0691H119.987V74.3984H90.2962C87.6014 74.3984 85.012 75.469 83.1082 77.3781L76.3948 84.0915C74.4805 86.0005 73.4099 88.5899 73.4099 91.2848Z",
	"M67.5772 91.2848V120.976H55.9065V94.8234C55.7378 94.7549 55.7219 94.7496 55.5532 94.6757L38.5139 111.715L30.2606 103.462L47.2999 86.4224C47.2313 86.2537 47.226 86.2379 47.1522 86.0691H21V74.3984H50.6908C53.3857 74.3984 55.9751 75.469 57.8789 77.3781L64.5923 84.0915C66.5066 86.0005 67.5772 88.5899 67.5772 91.2848Z",
] as const;

export function LogoMark({
	className,
	theme = "auto",
	decorative = false,
}: {
	className?: string;
	theme?: LogoTheme;
	/** Hide from AT when the wordmark sits beside it. */
	decorative?: boolean;
}) {
	return (
		<svg
			viewBox={LOGO_MARK_VIEWBOX}
			xmlns="http://www.w3.org/2000/svg"
			className={cn(
				"block h-[1em] w-auto shrink-0",
				themeClass[theme],
				className,
			)}
			fill="currentColor"
			role={decorative ? "presentation" : "img"}
			aria-hidden={decorative ? true : undefined}
			aria-label={decorative ? undefined : "Panara Cloud"}
		>
			{decorative ? null : <title>Panara Cloud</title>}
			{LOGO_MARK_PATHS.map((d) => (
				<path key={d} d={d} />
			))}
		</svg>
	);
}

/** The mark centred in a square slot, so it lines up with the icons and
    avatars around it. Size follows `className`. */
export function BrandMark({ className }: { className?: string }) {
	return (
		<span
			className={cn(
				"inline-flex size-7 shrink-0 items-center justify-center",
				className,
			)}
		>
			{/* `!`: sidebar buttons size every svg inside them to 16px. */}
			<LogoMark decorative className="h-[68%]! w-auto!" />
		</span>
	);
}

/**
 * Panara Cloud lockup: the mark alone, or the mark + "Panara Cloud", both in
 * the page ink. Size follows `em` (`text-base`, `text-lg`, …).
 */
export function Logo({
	className,
	variant = "full",
	theme = "auto",
}: LogoProps) {
	if (variant === "mark") {
		return <LogoMark className={className} theme={theme} />;
	}

	return (
		<span
			className={cn(
				"inline-flex items-center gap-[0.5em] font-sans font-medium tracking-tight",
				themeClass[theme],
				className,
			)}
		>
			<LogoMark theme={theme} decorative className="h-[1.15em]" />
			<span className="leading-none">Panara Cloud</span>
		</span>
	);
}
