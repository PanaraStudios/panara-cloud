"use client";

import { useEffect, useRef } from "react";

const SLIDE_MS = 220;

/* The rows painted as open: a sidebar button says so with `data-active`,
   the section and tree rows with the fill itself. */
const openRow = (host: HTMLElement) => {
	const rows = Array.from(
		host.querySelectorAll<HTMLElement>('[aria-current="page"]'),
	).filter(
		(row) =>
			row.matches("[data-active]") ||
			row.classList.contains("bg-sidebar-active"),
	);
	return rows.at(-1) ?? null;
};

/** The open row's highlight slides from the row that was open to the one
    that is now (owner), instead of jumping. Put it first inside the element
    that holds the rows, which must be `relative isolate`. It watches which
    row is marked open, so it needs nothing from the menu around it. While
    it slides it is the highlight: `data-sliding` on the holder makes the
    rows give up their own fill (app/globals.css). It sits under the rows,
    so it can never cover a label. Reduced motion: nothing moves. */
export function RowSlide() {
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		const pill = ref.current;
		const host = pill?.parentElement;
		if (!pill || !host) return;
		const still = window.matchMedia("(prefers-reduced-motion: reduce)");
		let last = openRow(host);
		let running: Animation | null = null;
		const frame = (row: HTMLElement, origin: DOMRect): Keyframe => {
			const rect = row.getBoundingClientRect();
			return {
				transform: `translate(${rect.left - origin.left + host.scrollLeft}px, ${rect.top - origin.top + host.scrollTop}px)`,
				width: `${rect.width}px`,
				height: `${rect.height}px`,
				borderRadius: getComputedStyle(row).borderRadius,
			};
		};
		const sync = () => {
			const next = openRow(host);
			if (next === last) return;
			const from = last;
			last = next;
			if (!from?.isConnected || !next || still.matches) return;
			const origin = host.getBoundingClientRect();
			const frames = [frame(from, origin), frame(next, origin)];
			// A row that is folded away or hidden (the rail) has no place.
			if (frames.some((each) => each.width === "0px")) return;
			running?.cancel();
			host.dataset.sliding = "on";
			const slide = pill.animate(frames, {
				duration: SLIDE_MS,
				easing: "cubic-bezier(0.22, 1, 0.36, 1)",
				fill: "both",
			});
			running = slide;
			const end = () => {
				if (running !== slide) return;
				running = null;
				// The row takes its fill back with transitions still off, so
				// the swap can't be seen; then the rows animate again.
				host.dataset.sliding = "off";
				requestAnimationFrame(() =>
					requestAnimationFrame(() => {
						if (running === null) delete host.dataset.sliding;
					}),
				);
			};
			slide.onfinish = end;
			slide.oncancel = end;
		};
		const observer = new MutationObserver(sync);
		observer.observe(host, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["aria-current", "data-active"],
		});
		return () => {
			observer.disconnect();
			running?.cancel();
			running = null;
			delete host.dataset.sliding;
		};
	}, []);
	return <span ref={ref} aria-hidden className="row-slide" />;
}
