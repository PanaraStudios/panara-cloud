import { useId } from "react";
import { LOGO_MARK_PATHS, LOGO_MARK_VIEWBOX } from "@/components/logo";
import { cn } from "@/lib/utils";

/** The panel's loading sign: the mark in a quiet grey with a band of violet
    light passing slowly across it, over a soft halo that breathes. With
    reduced motion nothing moves: the band rests on the middle of the mark. */
export function LogoLoader({
	className,
	label = "Loading",
}: {
	className?: string;
	label?: string;
}) {
	const id = useId();
	const clip = `${id}-mark`;
	const light = `${id}-light`;
	return (
		<div
			role="status"
			className={cn("relative inline-grid place-items-center", className)}
		>
			<span
				aria-hidden
				className="logo-loader-halo pointer-events-none absolute size-48 rounded-full bg-[radial-gradient(closest-side,rgb(var(--glow)/0.45),rgb(var(--glow)/0.12)_55%,transparent)] blur-2xl"
			/>
			<svg
				viewBox={LOGO_MARK_VIEWBOX}
				xmlns="http://www.w3.org/2000/svg"
				aria-hidden
				className="relative block size-16 overflow-visible"
			>
				<defs>
					<clipPath id={clip}>
						{LOGO_MARK_PATHS.map((d) => (
							<path key={d} d={d} />
						))}
					</clipPath>
					<linearGradient id={light} x1="0" y1="0" x2="1" y2="0.35">
						<stop offset="0" stopColor="var(--violet-lo)" stopOpacity="0" />
						<stop offset="0.38" stopColor="var(--violet-hi)" />
						<stop offset="0.5" stopColor="var(--lilac)" />
						<stop offset="0.62" stopColor="var(--violet-hi)" />
						<stop offset="1" stopColor="var(--violet-lo)" stopOpacity="0" />
					</linearGradient>
				</defs>
				<g className="fill-border-strong">
					{LOGO_MARK_PATHS.map((d) => (
						<path key={d} d={d} />
					))}
				</g>
				<g clipPath={`url(#${clip})`}>
					<rect
						className="logo-loader-sweep"
						x="-9"
						y="12"
						width="160"
						height="120"
						fill={`url(#${light})`}
					/>
				</g>
			</svg>
			<span className="sr-only">{label}</span>
		</div>
	);
}
