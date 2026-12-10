import type { CSSProperties } from "react";

/* What the festival scenes share. */

/** The i-th of a run of values spread over 0..1 with no visible pattern. */
export const scatter = (i: number, step: number, offset = 0) =>
	((i * step + offset) % 100) / 100;

export const vars = (values: Record<string, string | number>) =>
	values as CSSProperties;

/** Small stars that twinkle, over the upper part of the band. */
export function Stars({ count = 30 }: { count?: number }) {
	return Array.from({ length: count }, (_, i) => (
		<i
			key={i}
			className="fx-star"
			style={vars({
				"--x": `${scatter(i, 43, 9) * 100}%`,
				"--y": `${6 + scatter(i, 29) * 52}%`,
				"--s": `${1 + (i % 3) * 0.6}px`,
				"--d": `${2 + scatter(i, 61) * 3}s`,
				"--w": `${-scatter(i, 47) * 5}s`,
			})}
		/>
	));
}
