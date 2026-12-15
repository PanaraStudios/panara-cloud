import type { Terminal } from "@xterm/xterm";
import { useTheme } from "next-themes";
import { useEffect, useMemo, useRef } from "react";
import { terminalTheme } from "./terminal-theme";

/** Keeps a terminal in the panel's theme. xterm.js takes its colours when it
    is created and never looks again, so a theme change is handed to it. */
export function useTerminalTheme() {
	const { resolvedTheme } = useTheme();
	const terminal = useRef<Terminal | null>(null);
	// The terminal is created a frame after its effect runs: it reads the
	// theme of that moment, not of the render that scheduled it.
	const latest = useRef(resolvedTheme);
	latest.current = resolvedTheme;
	useEffect(() => {
		if (terminal.current) {
			terminal.current.options.theme = terminalTheme(resolvedTheme);
		}
	}, [resolvedTheme]);
	return useMemo(
		() => ({
			colors: () => terminalTheme(latest.current),
			/** The open terminal; null once it is disposed. */
			follow: (opened: Terminal | null) => {
				terminal.current = opened;
			},
		}),
		[],
	);
}
