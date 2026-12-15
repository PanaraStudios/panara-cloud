import assert from "node:assert/strict";
import { test } from "node:test";
import {
	actionShortcut,
	matchesShortcut,
	SEQUENCE_TIMEOUT,
	type ShortcutKey,
	sequenceKey,
	shortcutEventKey,
} from "./dashboard/shortcuts.ts";

const press = (key: string, held: Partial<ShortcutKey> = {}): ShortcutKey => ({
	key,
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	repeat: false,
	isComposing: false,
	keyCode: 0,
	code: "",
	...held,
});

test("a shortcut that names Shift needs it, and only it", () => {
	assert.equal(
		matchesShortcut(press("R", { shiftKey: true }), "shift+r", false),
		true,
	);
	assert.equal(matchesShortcut(press("r"), "shift+r", false), false);
	assert.equal(
		matchesShortcut(
			press("R", { shiftKey: true, ctrlKey: true }),
			"shift+r",
			false,
		),
		false,
	);
});

test("a plain key ignores presses with Shift held", () => {
	assert.equal(matchesShortcut(press("c"), "c", false), true);
	assert.equal(
		matchesShortcut(press("C", { shiftKey: true }), "c", false),
		false,
	);
	assert.equal(
		matchesShortcut(press("?", { shiftKey: true }), "?", false),
		true,
	);
});

test("mod is Command on a Mac and Control elsewhere", () => {
	assert.equal(
		matchesShortcut(press("s", { metaKey: true }), "mod+s", true),
		true,
	);
	assert.equal(
		matchesShortcut(press("s", { ctrlKey: true }), "mod+s", true),
		false,
	);
	assert.equal(
		matchesShortcut(press("s", { ctrlKey: true }), "mod+s", false),
		true,
	);
	assert.equal(
		matchesShortcut(press("Enter", { ctrlKey: true }), "mod+Enter", false),
		true,
	);
});

test("a symbol matches the character typed, whatever it took on the layout", () => {
	// German: '/' is Shift+7; macOS German: '[' is Option+5.
	assert.equal(
		matchesShortcut(press("/", { shiftKey: true, code: "Digit7" }), "/", true),
		true,
	);
	assert.equal(
		matchesShortcut(press("[", { altKey: true, code: "Digit5" }), "[", true),
		true,
	);
	// Windows AltGr arrives as Ctrl+Alt.
	assert.equal(
		matchesShortcut(
			press("]", { altKey: true, ctrlKey: true, code: "Digit9" }),
			"]",
			false,
		),
		true,
	);
	// Ctrl alone or Command is a different shortcut.
	assert.equal(
		matchesShortcut(press("/", { ctrlKey: true }), "/", false),
		false,
	);
	assert.equal(
		matchesShortcut(press("/", { metaKey: true }), "/", true),
		false,
	);
	// Shift+/ on a US keyboard types '?', not '/'.
	assert.equal(
		matchesShortcut(press("?", { shiftKey: true, code: "Slash" }), "/", true),
		false,
	);
});

test("a letter never fires with Option or Alt held", () => {
	assert.equal(matchesShortcut(press("g", { altKey: true }), "g", true), false);
	assert.equal(
		matchesShortcut(press("s", { altKey: true, metaKey: true }), "mod+s", true),
		false,
	);
});

test("a letter on a non-Latin layout counts as the key's Latin letter", () => {
	assert.equal(
		shortcutEventKey({ key: "п", code: "KeyG", shiftKey: false }),
		"g",
	);
	assert.equal(matchesShortcut(press("п", { code: "KeyG" }), "g", true), true);
	// A Latin layout that moves letters (German Z and Y) keeps the typed one.
	assert.equal(
		shortcutEventKey({ key: "z", code: "KeyY", shiftKey: false }),
		"z",
	);
});

test("an unshifted digit key is its digit on AZERTY", () => {
	assert.equal(
		shortcutEventKey({ key: "&", code: "Digit1", shiftKey: false }),
		"1",
	);
	assert.equal(
		matchesShortcut(press("&", { code: "Digit1" }), "1", true),
		true,
	);
	// Shift+1 on a US keyboard is '!', not 1.
	assert.equal(
		matchesShortcut(press("!", { code: "Digit1", shiftKey: true }), "1", true),
		false,
	);
});

test("a press without a key, a repeat or an IME composition matches nothing", () => {
	assert.equal(
		shortcutEventKey({ key: undefined as unknown as string, shiftKey: false }),
		null,
	);
	assert.equal(matchesShortcut(press("j", { repeat: true }), "j", true), false);
	assert.equal(
		matchesShortcut(press("j", { isComposing: true }), "j", true),
		false,
	);
	assert.equal(
		matchesShortcut(press("Process", { keyCode: 229 }), "j", true),
		false,
	);
});

test("a G sequence lasts one second", () => {
	const prefix = { key: "g", at: 1000 };
	assert.equal(sequenceKey(prefix, "p", 1500), "g p");
	assert.equal(sequenceKey(prefix, "p", 2000), "p");
	assert.equal(sequenceKey(null, "p", 1500), "p");
	assert.equal(SEQUENCE_TIMEOUT, 1000);
});

test("buttons take C or ⌘S from where they sit", () => {
	for (const label of [
		"New project",
		"Add domain",
		"Create key",
		"Invite member",
	])
		assert.equal(actionShortcut("create", label), "c");
	assert.equal(actionShortcut("create", "Import .env"), null);
	assert.equal(actionShortcut("create", "Docs"), null);
	assert.equal(actionShortcut(null, "New project"), null);
	assert.equal(actionShortcut("save", "Save"), "mod+s");
	assert.equal(actionShortcut("delete", "Delete"), "Backspace");
	assert.equal(actionShortcut("delete", "Deploy"), null);
});
