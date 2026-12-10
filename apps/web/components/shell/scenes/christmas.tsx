import type { ReactNode } from "react";
import { Stars, scatter, vars } from "./shared";

/* Christmas on the header band: a winter night over a snowed-in village,
   staged in the band's empty stretch, on the band's own violet (no blue or
   green: the owner's choice). The sky has a soft
   glow, stars, a moon, a sleigh that crosses now and then, falling snow in
   three depths and a string of lights along the top. The ground (only in the
   band's empty stretch, never at its corners) has snowy hills, a cottage with
   lit windows and chimney smoke, firs with lights, a snowman that waves and
   a pair of presents. Every drawing is made here; nothing is an image. */

const LIGHTS = ["#ff5a5f", "#ffd166", "#5ad1ff", "#7ee081", "#ff8fd0"];

function Snowfall() {
	return Array.from({ length: 34 }, (_, i) => {
		// Three depths: far flakes are small, dim and slow; near ones the
		// opposite.
		const depth = i % 3;
		return (
			<i
				key={i}
				className="xm-flake"
				data-depth={depth}
				style={vars({
					"--x": `${scatter(i, 37, 5) * 100}%`,
					"--s": `${1.5 + depth * 1.4 + (i % 2) * 0.6}px`,
					"--o": 0.35 + depth * 0.22 + scatter(i, 23) * 0.15,
					"--d": `${11 - depth * 3 + scatter(i, 61) * 4}s`,
					"--w": `${-scatter(i, 47) * 12}s`,
					"--sway": `${4 + depth * 5 + scatter(i, 29) * 6}px`,
					"--swayd": `${2.2 + scatter(i, 53) * 2.4}s`,
					"--rest": `${scatter(i, 53) * 80}%`,
				})}
			/>
		);
	});
}

/* Snow over the rest of what the band's gradient shows through: the whole
   band, behind its controls, and down the frame on both sides of the sheet.
   Fewer and fainter than in the scene, so the controls stay easy to read. */
export function ChristmasWindowSnow() {
	const band = Array.from({ length: 22 }, (_, i) => {
		const depth = i % 2;
		return (
			<i
				key={`band-${i}`}
				className="xm-flake"
				style={vars({
					"--x": `${scatter(i, 41, 3) * 100}%`,
					"--s": `${1.4 + depth * 1.1 + (i % 3) * 0.3}px`,
					"--o": 0.3 + depth * 0.2 + scatter(i, 19) * 0.12,
					"--d": `${10 - depth * 2.5 + scatter(i, 67) * 4}s`,
					"--w": `${-scatter(i, 43) * 12}s`,
					"--sway": `${3 + depth * 4 + scatter(i, 31) * 5}px`,
					"--swayd": `${2.4 + scatter(i, 59) * 2.2}s`,
				})}
			/>
		);
	});
	// The frame is a narrow strip: these fall the height of the window, a
	// few on each side, and barely sway so they stay inside it.
	const frame = Array.from({ length: 14 }, (_, i) => {
		const inFrame = `calc(var(--frame-gap) * ${(0.15 + scatter(i, 29) * 0.6).toFixed(2)})`;
		return (
			<i
				key={`frame-${i}`}
				className="xm-flake xm-drift"
				style={vars({
					"--x": i % 2 ? `calc(100% - ${inFrame})` : inFrame,
					"--s": `${1.6 + (i % 3) * 0.6}px`,
					"--o": 0.45 + scatter(i, 23) * 0.3,
					"--d": `${15 + scatter(i, 61) * 12}s`,
					"--w": `${-scatter(i, 47) * 27}s`,
					"--sway": "1.5px",
					"--swayd": `${2.6 + scatter(i, 53) * 2}s`,
				})}
			/>
		);
	});
	return [...band, ...frame];
}

/* A few real snow crystals among the dots, turning as they fall. */
function Crystals() {
	return Array.from({ length: 5 }, (_, i) => (
		<svg
			key={i}
			className="xm-crystal"
			viewBox="-6 -6 12 12"
			style={vars({
				"--x": `${4 + scatter(i, 31, 11) * 92}%`,
				"--s": `${8 + (i % 3) * 2}px`,
				"--d": `${9 + scatter(i, 61) * 5}s`,
				"--w": `${-scatter(i, 43) * 13}s`,
				"--sway": `${8 + scatter(i, 29) * 10}px`,
				"--rest": `${10 + scatter(i, 53) * 60}%`,
			})}
		>
			<title>Snowflake</title>
			{[0, 60, 120].map((turn) => (
				<path
					key={turn}
					transform={`rotate(${turn})`}
					stroke="currentColor"
					strokeWidth="1"
					strokeLinecap="round"
					fill="none"
					d="M0-5V5M0-3.2-1.6-4.6M0-3.2 1.6-4.6M0 3.2-1.6 4.6M0 3.2 1.6 4.6"
				/>
			))}
		</svg>
	));
}

/* A reindeer's legs as [line from hip to hoof, which end of its box the
   hip is on, which diagonal pair it runs with]. */
const LEGS: [d: string, hip: string, pair: 1 | 2][] = [
	["M-4 15-6.5 21", "100%", 1],
	["M-1.5 16-2.5 22", "100%", 2],
	["M2 16 3.5 22", "0%", 1],
	["M4.5 15 7.5 20.5", "0%", 2],
];

function Sleigh() {
	const deer = (x: number, lead: boolean) => (
		<g transform={`translate(${x} 0)`}>
			{/* Each leg swings from its hip; the two diagonal pairs take turns. */}
			<g stroke="#7a4f33" strokeWidth="1.3" strokeLinecap="round">
				{LEGS.map(([d, hip, pair]) => (
					<path
						key={d}
						className="xm-leg"
						data-n={pair}
						style={vars({ "--hip": hip })}
						d={d}
					/>
				))}
			</g>
			<ellipse cx="0" cy="13" rx="6" ry="3.3" fill="#b47c54" />
			<path
				stroke="#b47c54"
				strokeWidth="3"
				strokeLinecap="round"
				d="M4.5 11.5 7.5 8.8"
			/>
			<circle cx="8" cy="8.2" r="2.4" fill="#c18a61" />
			<path
				stroke="#f1dfc1"
				strokeWidth=".9"
				strokeLinecap="round"
				fill="none"
				d="M7.4 6.2 6.2 2.6M6.8 4.4 5 3.6M8.4 6.2 10 2.8M9.2 4.6 11 4.2"
			/>
			<circle
				cx="10.4"
				cy="8.6"
				r={lead ? 1.1 : 0.7}
				fill={lead ? "#ff4d4d" : "#3b2416"}
				className={lead ? "xm-nose" : undefined}
			/>
			<path fill="#f1dfc1" d="M-6.2 12.2-8 10.8-6.4 14Z" />
		</g>
	);
	return (
		<svg className="xm-sleigh" viewBox="0 0 110 26">
			<title>Sleigh</title>
			{[0, 1, 2, 3, 4].map((i) => (
				<circle
					key={i}
					className="xm-trail"
					cx={3 + i * 3.4}
					cy={15 + (i % 2) * 3 - i * 0.6}
					r={0.6 + i * 0.18}
					fill="#ffe08a"
					style={{ animationDelay: `${-i * 0.22}s` }}
				/>
			))}
			<path stroke="#e9c46a" strokeWidth=".7" fill="none" d="M44 13.5H96" />
			<path
				stroke="#f4c95d"
				strokeWidth="1.5"
				strokeLinecap="round"
				fill="none"
				d="M17 24H42Q47 24 48 19.5M23 20.5V24M39 20.5V24"
			/>
			<circle cx="24" cy="9.5" r="5" fill="#8b5a2b" />
			<path
				fill="#d62839"
				d="M17 9.5Q15.5 20.5 23 20.5H40Q46 20.5 46 14V12H35Q33 16.5 27 16.5 20.5 16.5 19.5 9.5Z"
			/>
			<circle cx="32" cy="11.2" r="4.6" fill="#e63946" />
			<circle cx="33.6" cy="5.6" r="2.4" fill="#f6d2b8" />
			<path fill="#fff" d="M31.6 6.6Q33.8 10.4 36 6.6 33.8 7.8 31.6 6.6Z" />
			<path fill="#e63946" d="M31.2 4.6Q33 0 28 1.4 31 2.2 31.2 4.6Z" />
			<circle cx="28" cy="1.5" r="1.1" fill="#fff" />
			<path
				stroke="#fff"
				strokeWidth="1.2"
				strokeLinecap="round"
				d="M31.3 4.5H36"
			/>
			{deer(62, false)}
			{deer(88, true)}
		</svg>
	);
}

/** The moving part, across the whole band and behind its controls. */
export function ChristmasSky() {
	return (
		<>
			<i className="xm-aurora" data-n="1" />
			<i className="xm-aurora" data-n="2" />
			<Stars count={16} />
			<i className="xm-shoot" style={vars({ "--w": "-4s" })} />
			<i
				className="xm-shoot"
				style={vars({ "--w": "-9.5s", left: "62%", top: "2px" })}
			/>
			<i className="xm-moon" />
			<Sleigh />
			<Snowfall />
			<Crystals />
			<span className="xm-garland">
				{LIGHTS.slice(0, 4).map((colour, i) => (
					<i
						key={colour}
						style={vars({
							"--c": colour,
							"--cx": `${8 + i * 16}px`,
							"--cy": i === 0 || i === 3 ? "5.4px" : "8px",
							"--w": `${-i * 0.6}s`,
						})}
					/>
				))}
			</span>
		</>
	);
}

function Mound({ width, y }: { width: number; y: number }) {
	return (
		<ellipse
			cx={width / 2}
			cy={y}
			rx={width / 2 - 1}
			ry="3.4"
			fill="url(#xm-mound)"
		/>
	);
}

const SHARED = (
	<defs>
		<linearGradient id="xm-mound" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0" stopColor="#fff" />
			<stop offset="1" stopColor="#e0d7fb" />
		</linearGradient>
		<linearGradient id="xm-fir" x1="0" y1="0" x2="1" y2="0">
			<stop offset="0" stopColor="#43d697" />
			<stop offset=".55" stopColor="#1f9d6b" />
			<stop offset="1" stopColor="#0c6b4b" />
		</linearGradient>
		<radialGradient id="xm-ball" cx=".35" cy=".3" r=".8">
			<stop offset="0" stopColor="#fff" />
			<stop offset="1" stopColor="#d8cff7" />
		</radialGradient>
		<linearGradient id="xm-wall" x1="0" y1="0" x2="1" y2="0">
			<stop offset="0" stopColor="#c98557" />
			<stop offset="1" stopColor="#8f5335" />
		</linearGradient>
	</defs>
);

const BULBS: [x: number, y: number][] = [
	[18.5, 15.5],
	[26, 18],
	[14.5, 27.5],
	[22, 29.5],
	[30, 28],
	[10.5, 40],
	[18, 42.5],
	[26.5, 42.5],
	[34, 40],
];

function Fir() {
	return (
		<svg viewBox="0 0 44 56" className="h-full w-auto overflow-visible">
			<title>Fir tree with lights</title>
			{SHARED}
			<Mound width={44} y={52.6} />
			<rect x="19.5" y="44" width="5" height="9" rx="1" fill="#6b4a35" />
			<g
				fill="url(#xm-fir)"
				stroke="url(#xm-fir)"
				strokeWidth="2"
				strokeLinejoin="round"
			>
				<path d="M22 22 39 45.5Q22 50 5 45.5Z" />
				<path d="M22 12 34 33Q22 37 10 33Z" />
				<path d="M22 4 29.5 20.5Q22 23.5 14.5 20.5Z" />
			</g>
			<g fill="#fff" fillOpacity=".95">
				<path d="M6.5 43.5Q10 40.5 14 44 18 41 22 44.5 26 41 30 44 34 40.5 37.5 43.5L40 46Q22 51 4 46Z" />
				<path d="M11.5 31.2Q14.5 28.8 18 31.8 22 29.2 26 31.8 29.5 28.8 32.5 31.2L35 33.5Q22 38 9 33.5Z" />
				<path d="M15.8 18.8Q18.8 16.6 22 19.2 25.2 16.6 28.2 18.8L30.5 21Q22 24.5 13.5 21Z" />
			</g>
			{BULBS.map(([x, y], i) => (
				<g
					key={`${x}-${y}`}
					className="xm-bulb"
					fill={LIGHTS[i % LIGHTS.length]}
					style={{ animationDelay: `${-((i * 7) % 9) * 0.27}s` }}
				>
					<circle cx={x} cy={y} r="3.6" fillOpacity=".3" />
					<circle cx={x} cy={y} r="1.7" />
				</g>
			))}
			<g className="xm-top">
				<circle cx="22" cy="4" r="6.5" fill="#ffe08a" fillOpacity=".3" />
				<path
					fill="#ffd866"
					d="M22-1 23.5 2.3 27 2.7 24.4 5.1 25.1 8.6 22 6.9 18.9 8.6 19.6 5.1 17 2.7 20.5 2.3Z"
				/>
			</g>
		</svg>
	);
}

function Cottage() {
	return (
		<svg viewBox="0 0 60 46" className="h-full w-auto overflow-visible">
			<title>Cottage in the snow</title>
			{SHARED}
			{[0, 1, 2].map((i) => (
				<circle
					key={i}
					className="xm-smoke"
					cx="43"
					cy="5"
					r="2.6"
					fill="#fff"
					style={{ animationDelay: `${-i * 1.1}s` }}
				/>
			))}
			<Mound width={60} y={43} />
			<ellipse
				cx="18"
				cy="43.2"
				rx="9"
				ry="1.8"
				fill="#ffd866"
				fillOpacity=".4"
			/>
			<ellipse
				cx="42"
				cy="43.2"
				rx="9"
				ry="1.8"
				fill="#ffd866"
				fillOpacity=".4"
			/>
			<rect x="40" y="8" width="6" height="13" fill="#8a4b3a" />
			<rect x="39" y="6.2" width="8" height="3.2" rx="1.6" fill="#fff" />
			<rect
				x="10"
				y="24"
				width="40"
				height="19.5"
				rx="1.5"
				fill="url(#xm-wall)"
			/>
			<path fill="#5d3324" d="M6 27 30 7.5 54 27Z" />
			<path
				fill="url(#xm-mound)"
				d="M3 26.5Q4 23 8 22L30 4.5 52 22Q56 23 57 26.5 52 29.5 47 26.8 42 30 37 27.2 32 30.4 27 27.2 22 30 17 26.8 12 29.8 8 26.8 5 28.5 3 26.5Z"
			/>
			<rect x="26" y="31.5" width="8" height="12" rx="1.2" fill="#5d3324" />
			<circle
				cx="30"
				cy="35"
				r="2.1"
				fill="none"
				stroke="#2f9e6f"
				strokeWidth="1.3"
			/>
			<circle cx="30" cy="33" r=".8" fill="#ef4444" />
			{[14, 38].map((x) => (
				<g key={x}>
					<rect
						className="xm-window"
						x={x}
						y="29"
						width="8"
						height="7.5"
						rx="1"
						fill="#ffd866"
					/>
					<path
						stroke="#8f5335"
						strokeWidth=".9"
						d={`M${x + 4} 29V36.5M${x} 32.7H${x + 8}`}
					/>
				</g>
			))}
		</svg>
	);
}

function Snowman() {
	return (
		<svg viewBox="0 0 32 40" className="h-full w-auto overflow-visible">
			<title>Snowman</title>
			{SHARED}
			<Mound width={32} y={37} />
			<path
				stroke="#6b4a35"
				strokeWidth="1.2"
				strokeLinecap="round"
				fill="none"
				d="M8.5 25 3 19.5M4.5 21 2.5 22.5"
			/>
			<g className="xm-wave">
				<path
					stroke="#6b4a35"
					strokeWidth="1.2"
					strokeLinecap="round"
					fill="none"
					d="M23.5 25 29 18.5M27.5 20.3 30 20.8M27.8 20 28 17.5"
				/>
			</g>
			<circle cx="16" cy="28.5" r="9" fill="url(#xm-ball)" />
			<circle cx="16" cy="14.5" r="6.5" fill="url(#xm-ball)" />
			<path
				fill="#ef4444"
				d="M10 18.8Q16 22.4 22 18.8L22.4 21.4Q16 25 9.6 21.4Z"
			/>
			<rect x="18.6" y="21" width="3.2" height="6.5" rx="1" fill="#d62839" />
			<rect x="10.5" y="6.3" width="11" height="2" rx="1" fill="#1f2937" />
			<rect x="12.6" y=".8" width="6.8" height="6" rx="1" fill="#1f2937" />
			<rect x="12.6" y="4.6" width="6.8" height="1.4" fill="#e63946" />
			<circle cx="13.7" cy="13" r=".95" fill="#1f2937" />
			<circle cx="18.3" cy="13" r=".95" fill="#1f2937" />
			<path fill="#fb923c" d="M16 14.8 21.8 16 16 17Z" />
			<circle cx="16" cy="26" r=".9" fill="#1f2937" />
			<circle cx="16" cy="30" r=".9" fill="#1f2937" />
		</svg>
	);
}

function Presents() {
	return (
		<svg viewBox="0 0 36 22" className="h-full w-auto overflow-visible">
			<title>Presents</title>
			{SHARED}
			<Mound width={36} y={19.6} />
			<rect x="3" y="7" width="14" height="13" rx="1.5" fill="#e63946" />
			<path stroke="#ffd866" strokeWidth="2" d="M10 7V20M3 12.5H17" />
			<path
				fill="none"
				stroke="#ffd866"
				strokeWidth="1.5"
				strokeLinecap="round"
				d="M10 7Q6 1.5 5.5 6M10 7Q14 1.5 14.5 6"
			/>
			<rect x="19" y="11" width="14" height="9" rx="1.5" fill="#3b82f6" />
			<path stroke="#fff" strokeWidth="1.8" d="M26 11V20" />
			<path
				fill="none"
				stroke="#fff"
				strokeWidth="1.3"
				strokeLinecap="round"
				d="M26 11Q23 7 22 10M26 11Q29 7 30 10"
			/>
		</svg>
	);
}

const ART: ReactNode[] = [
	<Cottage key="cottage" />,
	<Fir key="fir-1" />,
	<Fir key="fir-2" />,
	<Presents key="presents" />,
	<Snowman key="snowman" />,
	<Fir key="fir-3" />,
	<Fir key="fir-4" />,
	<Fir key="fir-5" />,
	<Snowman key="snowman-narrow" />,
	<Fir key="fir-narrow" />,
];

/* Snowy hills under what stands in the stretch. They thin out to nothing
   at both ends, so no snow reaches the band's corners. */
const HILLS = (
	<svg className="xm-hills" viewBox="0 0 1200 14" preserveAspectRatio="none">
		<title>Snowy hills</title>
		<defs>
			<linearGradient id="xm-snow" x1="0" y1="0" x2="0" y2="1">
				<stop offset="0" stopColor="#fff" />
				<stop offset="1" stopColor="#ded4fb" />
			</linearGradient>
		</defs>
		<path
			fill="#d6c8ff"
			fillOpacity=".3"
			d="M0 14Q70 3 150 7T320 6 480 8 640 5 820 8 1000 5 1130 8 1200 14Z"
		/>
		<path
			fill="url(#xm-snow)"
			d="M0 14Q90 7 180 9.5T360 9 560 10.5 760 8.5 960 10 1110 10 1200 14Z"
		/>
	</svg>
);

/** What stands in the band's empty stretch, widest stretch last. */
export const christmasGround = {
	floor: HILLS,
	art: (i: number) => ART[i],
	items: [
		[46, 40, 0],
		[27, 48, 2],
		[66, 40, 2],
		[57, 15, 2],
		[13, 30, 2],
		[85, 46, 2],
		[4, 34, 3],
		[95, 30, 3],
		// On a phone the stretch fits three pieces with air between them: a
		// snowman and one fir, set wider apart than the firs of a wide band.
		[80, 28, 4],
		[17, 38, 4],
	] as [left: number, height: number, tier: 0 | 1 | 2 | 3 | 4][],
};
