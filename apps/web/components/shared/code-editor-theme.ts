import { tags as t } from "@lezer/highlight";
import { githubDarkInit, githubLightInit } from "@uiw/codemirror-theme-github";

// The editors sit in the same well as the logs and the terminal, and colour
// code with the logs' ANSI tokens (app/globals.css), so every colour follows
// the theme and passes AA on the well: keys violet, strings green, numbers
// and booleans amber, variables blue, comments and punctuation grey.
const settings = {
	background: "var(--terminal-bg)",
	foreground: "var(--terminal-fg)",
	caret: "var(--ring)",
	selection: "rgb(var(--glow) / 0.3)",
	selectionMatch: "rgb(var(--glow) / 0.14)",
	lineHighlight: "var(--accent)",
	gutterBackground: "var(--terminal-bg)",
	gutterForeground: "var(--terminal-faint)",
	gutterActiveForeground: "var(--terminal-fg)",
	gutterBorder: "transparent",
};

const styles = [
	{ tag: [t.standard(t.tagName), t.tagName], color: "var(--ansi-magenta)" },
	{
		tag: [t.comment, t.lineComment, t.blockComment],
		color: "var(--terminal-faint)",
		fontStyle: "italic",
	},
	{
		tag: [t.bracket, t.punctuation, t.separator, t.operator],
		color: "var(--terminal-muted)",
	},
	{
		tag: [
			t.className,
			t.propertyName,
			t.attributeName,
			t.definition(t.propertyName),
		],
		color: "var(--ansi-magenta)",
	},
	{
		tag: [t.variableName, t.special(t.variableName)],
		color: "var(--ansi-blue)",
	},
	{
		tag: [t.keyword, t.typeName, t.typeOperator, t.modifier],
		color: "var(--ansi-bright-magenta)",
	},
	{
		tag: [t.string, t.special(t.string), t.meta, t.regexp, t.content],
		color: "var(--ansi-green)",
	},
	{
		tag: [t.number, t.atom, t.bool, t.null, t.unit],
		color: "var(--ansi-yellow)",
	},
	{ tag: [t.name, t.quote], color: "var(--ansi-cyan)" },
	{
		tag: [t.heading, t.strong],
		color: "var(--terminal-fg)",
		fontWeight: "bold",
	},
	{ tag: t.emphasis, color: "var(--terminal-fg)", fontStyle: "italic" },
	{ tag: t.deleted, color: "var(--ansi-red)" },
	{ tag: [t.url, t.escape, t.link], color: "var(--ansi-cyan)" },
	{ tag: t.link, textDecoration: "underline" },
	{ tag: t.strikethrough, textDecoration: "line-through" },
	{ tag: t.invalid, color: "var(--ansi-red)" },
];

const studioDark = githubDarkInit({ settings, styles });
const studioLight = githubLightInit({ settings, styles });

/** The CodeMirror theme for next-themes' resolved theme. */
export const codeEditorTheme = (resolvedTheme: string | undefined) =>
	resolvedTheme === "dark" ? studioDark : studioLight;
