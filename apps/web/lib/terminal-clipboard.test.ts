import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

// The package ships CommonJS only, which Node cannot name-import.
const { Terminal } = createRequire(import.meta.url)(
	"@xterm/xterm",
) as typeof import("@xterm/xterm");

// What a container prints reaches the terminal as it is. OSC 52 lets output
// write the viewer's clipboard and ask for its content, which would come back
// as input to the container. Copying a selection and pasting are the
// browser's own and need no add-on.

const root = new URL("../", import.meta.url);

const sources = (folder: string): string[] =>
	readdirSync(new URL(folder, root), { withFileTypes: true }).flatMap(
		(entry) => {
			const path = `${folder}${entry.name}`;
			if (entry.isDirectory()) return sources(`${path}/`);
			return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts")
				? [path]
				: [];
		},
	);

test("no terminal loads an add-on that answers OSC 52", () => {
	const loading = ["app/", "components/", "lib/"]
		.flatMap(sources)
		.filter((path) =>
			/addon-clipboard|ClipboardAddon|registerOscHandler\(\s*52/.test(
				readFileSync(new URL(path, root), "utf8"),
			),
		);
	assert.deepEqual(loading, []);
	const manifest = JSON.parse(
		readFileSync(new URL("package.json", root), "utf8"),
	) as { dependencies: Record<string, string> };
	assert.equal("@xterm/addon-clipboard" in manifest.dependencies, false);
});

test("the terminal neither writes nor reports the clipboard for OSC 52", async () => {
	const calls: string[] = [];
	Object.defineProperty(globalThis.navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => void calls.push(`write ${text}`),
			readText: async () => {
				calls.push("read");
				return "dummy-secret";
			},
		},
	});
	const term = new Terminal();
	const sent: string[] = [];
	term.onData((data) => sent.push(data));
	await new Promise<void>((done) =>
		term.write("\x1b]52;c;ZHVtbXk=\x07\x1b]52;c;?\x07", done),
	);
	await new Promise((done) => setTimeout(done, 0));
	assert.deepEqual(calls, []);
	assert.deepEqual(sent, []);
	term.dispose();
});
