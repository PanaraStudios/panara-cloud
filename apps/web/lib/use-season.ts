"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { isSeason, type Season, seasonOn } from "@/lib/seasons";

const OFF_KEY = "panara-cloud:festive-header";
const PREVIEW_KEY = "panara-cloud:season-preview";
const CHANGED = "panara-cloud:festive-header-changed";

function readOff() {
	try {
		return localStorage.getItem(OFF_KEY) === "off";
	} catch {
		return false;
	}
}

/** Turns the festive header on or off for this browser. */
export function setFestiveHeader(on: boolean) {
	try {
		if (on) localStorage.removeItem(OFF_KEY);
		else localStorage.setItem(OFF_KEY, "off");
	} catch {
		// Private windows and blocked storage: the choice lasts for the page.
	}
	window.dispatchEvent(new Event(CHANGED));
}

function subscribe(notify: () => void) {
	window.addEventListener(CHANGED, notify);
	window.addEventListener("storage", notify);
	return () => {
		window.removeEventListener(CHANGED, notify);
		window.removeEventListener("storage", notify);
	};
}

/* `?season=christmas` on any page shows that festival for the rest of the
   tab's life, so a scene can be looked at out of season; `?season=none`
   ends it. */
function preview(): Season | null {
	try {
		const asked = new URLSearchParams(window.location.search).get("season");
		if (asked) {
			if (isSeason(asked)) sessionStorage.setItem(PREVIEW_KEY, asked);
			else sessionStorage.removeItem(PREVIEW_KEY);
		}
		const stored = sessionStorage.getItem(PREVIEW_KEY);
		return isSeason(stored) ? stored : null;
	} catch {
		return null;
	}
}

const today = () => preview() ?? seasonOn(new Date());

/** Today's festival, and whether this browser wants to see it. The date is
    looked at again every hour, so a panel left open follows the calendar. */
export function useSeason(): { season: Season | null; shown: boolean } {
	const [season, setSeason] = useState<Season | null>(today);
	useEffect(() => {
		const timer = window.setInterval(() => setSeason(today()), 3_600_000);
		return () => window.clearInterval(timer);
	}, []);
	const off = useSyncExternalStore(subscribe, readOff, () => false);
	return { season, shown: season !== null && !off };
}
