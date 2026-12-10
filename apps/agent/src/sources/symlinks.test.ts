import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type BuildInput, buildScript } from "../applications/builders";
import { envFileCommand } from "../applications/builders/utils";
import { readContained, writeText } from "../compose/host";
import { LocalHost } from "../host/local";
import { quote } from "../lib/shell";
import { buildCloneScript, removeEscapingSymlinks } from "./clone";

let root: string;
let code: string;
let secret: string;
const host = new LocalHost();

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "panara-cloud-links-"));
	code = join(root, "code");
	mkdirSync(join(code, "sub"), { recursive: true });
	secret = join(root, "host-secret");
	writeFileSync(secret, "root:hash\n");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const isLink = (path: string) => {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
};

const lstatSafe = (path: string) => {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
};

describe("symlinks from untrusted repositories", () => {
	test("the clone script strips links leaving the checkout", () => {
		expect(
			buildCloneScript({
				url: "https://example.com/r.git",
				branch: "main",
				dest: "/etc/panara-cloud/applications/a/code",
			}),
		).toContain(removeEscapingSymlinks('"$dest"'));
	});

	test("links pointing outside are removed, links inside are kept", async () => {
		writeFileSync(join(code, "real.yml"), "services: {}\n");
		symlinkSync(secret, join(code, "docker-compose.yml"));
		symlinkSync("../../host-secret", join(code, "sub", "relative"));
		symlinkSync("/", join(code, "rootfs"));
		symlinkSync("real.yml", join(code, "alias.yml"));
		symlinkSync("../real.yml", join(code, "sub", "up.yml"));
		symlinkSync("sub", join(code, "subdir"));
		const result = await host.run(`dest=${quote(code)}
${removeEscapingSymlinks('"$dest"')}`);
		expect(result).toContain("docker-compose.yml: it points outside");
		expect(isLink(join(code, "docker-compose.yml"))).toBe(false);
		expect(isLink(join(code, "sub", "relative"))).toBe(false);
		expect(isLink(join(code, "rootfs"))).toBe(false);
		expect(isLink(join(code, "alias.yml"))).toBe(true);
		expect(isLink(join(code, "sub", "up.yml"))).toBe(true);
		expect(isLink(join(code, "subdir"))).toBe(true);
	});

	// BSD and BusyBox realpath have no -m, and readlink -f cannot follow a
	// link through a directory that does not exist. Linux only: the test
	// stands in for realpath alone, and macOS's readlink -f does follow one.
	test.skipIf(process.platform !== "linux")(
		"a link no tool on the server can resolve is removed, and the script goes on",
		async () => {
			const bin = join(root, "bin");
			mkdirSync(bin);
			writeFileSync(join(bin, "realpath"), "#!/bin/sh\nexit 1\n");
			chmodSync(join(bin, "realpath"), 0o755);
			symlinkSync("missing/dir/file", join(code, "dangling"));
			symlinkSync("sub", join(code, "subdir"));
			symlinkSync(secret, join(code, "escape"));
			const sweep = `set -e\ndest=${quote(code)}\n${removeEscapingSymlinks('"$dest"')}\necho went-on`;

			// GNU tools resolve it: it points inside the checkout and stays.
			expect(await host.run(sweep)).toBe(
				`Removed symlink ${code}/escape: it points outside the repository\nwent-on\n`,
			);
			expect(isLink(join(code, "dangling"))).toBe(true);

			symlinkSync(secret, join(code, "escape"));
			const result = await host.exec(`PATH=${quote(bin)}:"$PATH"\n${sweep}`);
			expect(result.output).toContain(
				`Removed symlink ${code}/dangling: its target could not be resolved\n`,
			);
			expect(result.output).toContain(
				`Removed symlink ${code}/escape: it points outside the repository\n`,
			);
			expect(result.output).toContain("went-on");
			expect(result.code).toBe(0);
			expect(isLink(join(code, "dangling"))).toBe(false);
			expect(isLink(join(code, "escape"))).toBe(false);
			expect(isLink(join(code, "subdir"))).toBe(true);
		},
	);

	test("the Dockerfile .env replaces a planted symlink", async () => {
		symlinkSync(secret, join(code, ".env"));
		await host.run(
			`set -e\n${envFileCommand(code, join(code, "Dockerfile"), ["A=1"])}`,
		);
		expect(readFileSync(secret, "utf8")).toBe("root:hash\n");
		expect(isLink(join(code, ".env"))).toBe(false);
		expect(readFileSync(join(code, ".env"), "utf8")).toBe("A=1");
	});

	test("the Dockerfile .env refuses a directory leaving the checkout", async () => {
		symlinkSync(root, join(code, "out"));
		const result = await host.exec(
			`set -e\n${envFileCommand(code, join(code, "out", "Dockerfile"), ["A=1"])}`,
		);
		expect(result.code).not.toBe(0);
		expect(result.output).toContain("Path escapes its base directory");
	});

	test("the guard refuses a base directory that was itself replaced by a symlink", async () => {
		const outside = join(root, "outside");
		mkdirSync(outside);
		const files = join(root, "files");
		symlinkSync(outside, files);
		const result = await host.exec(
			`set -e\n${envFileCommand(files, join(files, "Dockerfile"), ["A=1"])}`,
		);
		expect(result.code).not.toBe(0);
		expect(result.output).toContain("Path escapes its base directory");
		expect(lstatSafe(join(outside, ".env"))).toBe(false);
	});

	// /proc/<pid>/fd containment checks: Linux hosts only.
	test.skipIf(process.platform !== "linux")(
		"compose writes replace a planted symlink",
		async () => {
			symlinkSync(secret, join(code, ".env"));
			await writeText(host, code, join(code, ".env"), "A=1\n", 0o600);
			expect(readFileSync(secret, "utf8")).toBe("root:hash\n");
			expect(isLink(join(code, ".env"))).toBe(false);
			expect(readFileSync(join(code, ".env"), "utf8")).toBe("A=1\n");
			await writeText(host, code, join(code, "new", "compose.yml"), "x\n");
			expect(readFileSync(join(code, "new", "compose.yml"), "utf8")).toBe(
				"x\n",
			);
		},
	);

	test("compose writes refuse a directory leaving the base", async () => {
		symlinkSync(root, join(code, "out"));
		await expect(
			writeText(host, code, join(code, "out", "host-secret"), "pwned"),
		).rejects.toThrow("pointing outside");
		expect(readFileSync(secret, "utf8")).toBe("root:hash\n");
	});

	test.skipIf(process.platform !== "linux")(
		"compose reads refuse a symlink leaving the base",
		async () => {
			symlinkSync(secret, join(code, "docker-compose.yml"));
			await expect(
				readContained(host, code, join(code, "docker-compose.yml")),
			).rejects.toThrow("pointing outside");
			writeFileSync(join(code, "real.yml"), "services: {}\n");
			symlinkSync("real.yml", join(code, "alias.yml"));
			expect(await readContained(host, code, join(code, "alias.yml"))).toBe(
				"services: {}\n",
			);
			expect(await readContained(host, code, join(code, "missing.yml"))).toBe(
				null,
			);
		},
	);
});

// Runs a real build script with stand-ins for the build tools. `docker cp`
// writes into its destination the way the CLI does, following a symlink
// there; curl fails so a missing stand-in can never reach the network.
describe("builds on a reused code directory", () => {
	let outside: string;
	let bin: string;

	const tool = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};

	beforeEach(() => {
		outside = join(root, "outside");
		mkdirSync(outside);
		bin = join(root, "bin");
		mkdirSync(bin);
		tool("curl", "exit 1");
		tool("nixpacks", "exit 0");
		tool(
			"docker",
			'if [ "$1" = cp ]; then echo published > "$3/index.html"; fi',
		);
	});

	const build = (overrides: Partial<BuildInput>) =>
		host.exec(
			`export PATH=${quote(bin)}:"$PATH"\n${buildScript({
				appName: "app-test-abc123",
				codeDir: code,
				buildType: "nixpacks",
				buildPath: "",
				dockerfile: "Dockerfile",
				isStaticSpa: false,
				railpackVersion: "0.15.4",
				herokuVersion: "24",
				cleanCache: false,
				createEnvFile: false,
				env: [],
				buildArgs: [],
				buildSecrets: {},
				nonce: "n0nce",
				...overrides,
			})}`,
		);

	test("a link an earlier publish copy left is removed before the next copy", async () => {
		mkdirSync(join(code, "dist"));
		symlinkSync(outside, join(code, "dist", "x"));
		const result = await build({ publishDirectory: "dist/x" });
		expect(result.code).toBe(0);
		expect(result.output).toContain("dist/x: it points outside");
		expect(lstatSafe(join(outside, "index.html"))).toBe(false);
		expect(readFileSync(join(code, "dist", "x", "index.html"), "utf8")).toBe(
			"published\n",
		);
	});

	test("the publish copy refuses a destination that leaves the code directory", async () => {
		mkdirSync(join(code, "dist"));
		tool(
			"nixpacks",
			`ln -s ${quote(outside)} ${quote(join(code, "dist", "x"))}`,
		);
		for (const publishDirectory of ["dist/x", "dist/x/deep"]) {
			const result = await build({ publishDirectory });
			expect(result.code).not.toBe(0);
			expect(result.output).toContain("Path escapes its base directory");
		}
		expect(lstatSafe(join(outside, "index.html"))).toBe(false);
		expect(lstatSafe(join(outside, "deep"))).toBe(false);
	});

	test("the publish copy still lands in the code directory itself", async () => {
		const result = await build({ publishDirectory: "." });
		expect(result.code).toBe(0);
		expect(readFileSync(join(code, "index.html"), "utf8")).toBe("published\n");
	});

	test("railpack's plan replaces a planted symlink", async () => {
		const plan = join(code, "railpack-plan.json");
		tool(
			"railpack",
			[
				`if [ "$1" = --version ]; then ln -sf ${quote(secret)} ${quote(plan)}; echo 0.15.4; exit 0; fi`,
				'echo plan > "$4"; echo info > "$6"',
			].join("\n"),
		);
		const result = await build({ buildType: "railpack" });
		expect(result.code).toBe(0);
		expect(readFileSync(secret, "utf8")).toBe("root:hash\n");
		expect(isLink(plan)).toBe(false);
		expect(readFileSync(plan, "utf8")).toBe("plan\n");
	});
});
