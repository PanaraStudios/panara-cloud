import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DARK_ANSI, LIGHT_ANSI } from "./terminal-theme.ts";

// xterm.js takes colours, not CSS variables, so the terminal keeps its own
// copy of the palette the logs read from globals.css. The two must not drift.
const css = readFileSync(
	new URL("../app/globals.css", import.meta.url),
	"utf8",
);

const ansiTokens = (selector: string) => {
	const start = css.search(
		new RegExp(`^${selector} \\{\\n\\t--terminal-paste`, "m"),
	);
	assert.notEqual(start, -1, `no ANSI block for ${selector}`);
	const block = css.slice(start, css.indexOf("}", start));
	return Object.fromEntries(
		[...block.matchAll(/--ansi-([a-z-]+): (#[0-9a-f]{6});/g)].map(
			([, name, value]) => [
				name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
				value,
			],
		),
	);
};

test("the light terminal uses the light logs' ANSI colours", () => {
	assert.deepEqual(ansiTokens(":root"), LIGHT_ANSI);
});

test("the dark terminal uses the dark logs' ANSI colours", () => {
	assert.deepEqual(ansiTokens("\\.dark"), DARK_ANSI);
});
