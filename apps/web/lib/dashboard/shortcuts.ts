export type ShortcutKey = Pick<
	KeyboardEvent,
	| "key"
	| "metaKey"
	| "ctrlKey"
	| "altKey"
	| "shiftKey"
	| "repeat"
	| "isComposing"
	| "keyCode"
> & { code?: string };

export function isMacPlatform(platform: string) {
	return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/** The key a press stands for, lower-cased: the character typed, except
    where the layout puts something else on a key a shortcut names. A letter
    typed on a non-Latin layout (Cyrillic, Greek) is the Latin letter of the
    same key, and a digit key pressed alone that types a symbol (French
    AZERTY) is its digit. Extensions and synthetic events can dispatch keydown
    without a key: null. */
export function shortcutEventKey(
	event: Pick<ShortcutKey, "key" | "code" | "shiftKey"> & { altKey?: boolean },
): string | null {
	const { key, code = "" } = event;
	if (typeof key !== "string" || key.length === 0) return null;
	const lower = key.toLowerCase();
	if (lower.length !== 1) return lower;
	const letter = /^Key([A-Z])$/.exec(code)?.[1];
	if (letter && !/^[\x20-\x7e]$/.test(lower)) return letter.toLowerCase();
	const digit = /^Digit([0-9])$/.exec(code)?.[1];
	if (digit && !event.shiftKey && !event.altKey && !/^[0-9]$/.test(lower))
		return digit;
	return lower;
}

export function matchesShortcut(
	event: ShortcutKey,
	shortcut: string,
	mac: boolean,
) {
	const eventKey = shortcutEventKey(event);
	if (
		eventKey === null ||
		event.isComposing ||
		event.keyCode === 229 ||
		event.repeat
	)
		return false;
	const mod = shortcut.startsWith("mod+");
	const rest = mod ? shortcut.slice(4) : shortcut;
	const shift = rest.startsWith("shift+");
	const key = (shift ? rest.slice(6) : rest).toLowerCase();
	// A digit or a symbol ('?', '/', '[') is matched by the character typed,
	// whatever Shift, Option or AltGr (Ctrl+Alt on Windows) it takes on the
	// layout: '/' is Shift+7 on a German keyboard, '[' is Option+5.
	if (!mod && !shift && key.length === 1 && !/[a-z]/.test(key)) {
		return (
			eventKey === key && !event.metaKey && (!event.ctrlKey || event.altKey)
		);
	}
	if (event.altKey) return false;
	if (event.metaKey !== (mod && mac) || event.ctrlKey !== (mod && !mac))
		return false;
	if (event.shiftKey !== shift) return false;
	return eventKey === key;
}

export const SEQUENCE_TIMEOUT = 1000;
export function sequenceKey(
	prefix: { key: string; at: number } | null,
	key: string,
	now: number,
) {
	return prefix && now - prefix.at < SEQUENCE_TIMEOUT
		? `${prefix.key} ${key}`
		: key;
}

/** The key a button takes from the place it sits in: `C` for the page's
    "New …", "Add …", "Create …" or "Invite …", ⌘S for a Save, ⌫ for the
    selection bar's Delete (which asks before deleting anything). */
export function actionShortcut(action: string | null, label: string) {
	if (action === "create" && /^(Create|Add|New|Invite)\b/.test(label))
		return "c";
	if (action === "save" && /^Save\b/.test(label)) return "mod+s";
	if (action === "delete" && /^Delete\b/.test(label)) return "Backspace";
	return null;
}

// "G then letter" inside a service or a server: [letter, title, section
// under its URL]. A letter is live only where the second sidebar has the
// section.
export const SERVICE_SHORTCUTS = [
	["o", "Overview", undefined],
	["c", "Source (applications, compose)", "source"],
	["d", "Deployments (applications, compose)", "deployments"],
	["l", "Logs", "logs"],
	["m", "Metrics", "metrics"],
	["b", "Backups (databases)", "backups"],
	["e", "Environment variables", "settings/environment"],
] as const;

export const SERVER_SHORTCUTS = [
	["o", "Overview", undefined],
	["c", "Containers", "containers"],
	["t", "Terminal", "terminal"],
	["m", "Monitoring", "monitoring"],
] as const;

export const ACCOUNT_SHORTCUT = "u";
