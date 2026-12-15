/** The ANSI colours of a terminal, by xterm.js's names. */
type AnsiColors = {
	black: string;
	red: string;
	green: string;
	yellow: string;
	blue: string;
	magenta: string;
	cyan: string;
	white: string;
	brightBlack: string;
	brightRed: string;
	brightGreen: string;
	brightYellow: string;
	brightBlue: string;
	brightMagenta: string;
	brightCyan: string;
	brightWhite: string;
};

/** The light well's colours: the `--ansi-*` tokens of `:root` in
    app/globals.css, which logs use (each at least 4.5:1 on #fafafb). */
export const LIGHT_ANSI: AnsiColors = {
	black: "#26262a",
	red: "#b93d33",
	green: "#1a7f52",
	yellow: "#8f6210",
	blue: "#2f5fc4",
	magenta: "#6d28d9",
	cyan: "#0f7383",
	white: "#6b6b74",
	brightBlack: "#5e5e68",
	brightRed: "#9b2c23",
	brightGreen: "#166b45",
	brightYellow: "#7a5208",
	brightBlue: "#234ea8",
	brightMagenta: "#5b21b6",
	brightCyan: "#0b5f6c",
	brightWhite: "#0b0b0d",
};

/** The dark well's colours: the `--ansi-*` tokens of `.dark` (the studio's
    status colours and tones that sit with them, each at least 5.9:1). */
export const DARK_ANSI: AnsiColors = {
	black: "#8c8c94",
	red: "#ef7d73",
	green: "#7fd6a8",
	yellow: "#e6b566",
	blue: "#8fb3f5",
	magenta: "#c4b5fd",
	cyan: "#7fd0dc",
	white: "#ededf0",
	brightBlack: "#adadb6",
	brightRed: "#f5a49c",
	brightGreen: "#a6e6c3",
	brightYellow: "#f0cd92",
	brightBlue: "#b3cbf8",
	brightMagenta: "#ddd6fe",
	brightCyan: "#a8e2ea",
	brightWhite: "#ffffff",
};

/** xterm.js colours for the theme: the logs' ANSI palette, the terminal
    well's ink, a lilac (dark) or violet (light) cursor and the violet
    selection the rest of the panel uses. The background stays transparent,
    so the well behind it shows.

    The selection is the panel's violet at 30% over the well, written as the
    opaque colour that gives: xterm.js mixes a translucent selection with the
    theme's background, and a transparent background counts as black. */
export function terminalTheme(resolvedTheme: string | undefined) {
	const dark = resolvedTheme === "dark";
	return {
		...(dark ? DARK_ANSI : LIGHT_ANSI),
		background: "rgba(0, 0, 0, 0)",
		foreground: dark ? "#ededf0" : "#16161a",
		cursor: dark ? "#c4b5fd" : "#6d28d9",
		cursorAccent: dark ? "#141417" : "#fafafb",
		selectionBackground: dark ? "#331f57" : "#d4c0f7",
	};
}
