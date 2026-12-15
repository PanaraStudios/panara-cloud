import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { LocalHost } from "../host/local";
import type { Host } from "../host/types";
import { readContained, writeText } from "./host";

// The containment checks read /proc/<pid>/fd, which only Linux hosts have.
describe.skipIf(process.platform !== "linux")(
	"agent file access in container-writable directories",
	() => {
		const host = new LocalHost();
		const setup = () => {
			const root = mkdtempSync(join(tmpdir(), "panara-cloud-audit-"));
			const base = join(root, "base");
			const outside = join(root, "outside");
			mkdirSync(join(base, "code"), { recursive: true });
			mkdirSync(outside);
			writeFileSync(join(outside, "secret"), "host secret");
			return { base, outside };
		};

		test("reads refuse a file that resolves outside the base", async () => {
			const { base, outside } = setup();
			symlinkSync(join(outside, "secret"), join(base, "code", "source.yml"));
			await expect(
				readContained(host, base, join(base, "code", "source.yml")),
			).rejects.toThrow(/outside/);
			writeFileSync(join(base, "code", "ok.yml"), "services: {}\n");
			expect(
				await readContained(host, base, join(base, "code", "ok.yml")),
			).toBe("services: {}\n");
			expect(await readContained(host, base, join(base, "missing"))).toBeNull();
		});

		// A repository decides how large its files are; one past the limit is
		// refused on the server, not brought over to be refused here.
		test("a read with a size limit does not bring a larger file over", async () => {
			const { base } = setup();
			let transferred = 0;
			const counting = {
				exec: async (command: string) => {
					const result = await host.exec(command);
					transferred += result.output.length;
					return result;
				},
			} as unknown as Host;
			const file = (name: string, text: string) => {
				writeFileSync(join(base, "code", name), text);
				return join(base, "code", name);
			};
			const large = file("large.yml", "a".repeat(64 * 1024));
			await expect(readContained(counting, base, large, 1024)).rejects.toThrow(
				`${large} is larger than 1 KiB`,
			);
			expect(transferred).toBeLessThanOrEqual(3 * 1024);
			// The limit is in characters, as the parser's is.
			await expect(
				readContained(host, base, file("over.yml", "a".repeat(1025)), 1024),
			).rejects.toThrow("is larger than 1 KiB");
			const accented = "é".repeat(1024);
			expect(
				await readContained(host, base, file("at.yml", accented), 1024),
			).toBe(accented);
			expect(await readContained(host, base, large)).toHaveLength(64 * 1024);
			expect(
				await readContained(host, base, join(base, "missing"), 1024),
			).toBeNull();
		});

		test("writes refuse a directory swapped for a symlink, even via the sudo retry", async () => {
			const { base, outside } = setup();
			symlinkSync(outside, join(base, "files"));
			await expect(
				writeText(host, base, join(base, "files", "secret"), "pwned"),
			).rejects.toThrow(/symlink/);
			expect(readFileSync(join(outside, "secret"), "utf8")).toBe("host secret");
			await writeText(host, base, join(base, "code", "a", "b.txt"), "fine");
			expect(readFileSync(join(base, "code", "a", "b.txt"), "utf8")).toBe(
				"fine",
			);
		});

		test.each([
			["the service's folder", (base: string) => base],
			["code/", (base: string) => join(base, "code")],
		])(
			"a write replaces a symlink to a directory planted at the file's own path (base: %s)",
			async (_name, baseOf) => {
				const { base, outside } = setup();
				const target = join(base, "code", "docker-compose.yml");
				mkdirSync(join(outside, "dir"));
				symlinkSync(join(outside, "dir"), target);
				await writeText(host, baseOf(base), target, "services: {}\n");
				expect(readdirSync(join(outside, "dir"))).toEqual([]);
				expect(lstatSync(target).isFile()).toBe(true);
				expect(readFileSync(target, "utf8")).toBe("services: {}\n");
			},
		);

		test("a write refuses a directory in the file's place and leaves nothing in it", async () => {
			const { base } = setup();
			const target = join(base, "code", ".env");
			mkdirSync(target);
			await expect(
				writeText(host, join(base, "code"), target, "A=1\n", 0o600),
			).rejects.toThrow(
				`Could not write ${target}: a directory is in its place. Remove that directory and deploy again.`,
			);
			expect(readdirSync(target)).toEqual([]);
			expect(readdirSync(join(base, "code"))).toEqual([".env"]);
		});
	},
);

// Runs everywhere: the script itself, since the tests above need Linux.
describe("the script a write sends to the host", () => {
	const recordingHost = (code: number) => {
		const scripts: string[] = [];
		const host = {
			exec: async (script: string) => {
				scripts.push(script);
				return { code, output: "" };
			},
		} as unknown as Host;
		return { host, scripts };
	};

	test("renames onto the path itself, never into a directory the path leads to", async () => {
		const { host, scripts } = recordingHost(0);
		await writeText(host, "/srv/app/code", "/srv/app/code/.env", "A=1\n");
		expect(scripts).toHaveLength(1);
		expect(scripts[0]).toContain(`mv -fT "$tmp" /srv/app/code/.env`);
		expect(scripts[0]).not.toMatch(/mv -f "\$tmp"/);
	});

	test("a directory in the file's place is reported without a sudo retry", async () => {
		const { host, scripts } = recordingHost(8);
		await expect(
			writeText(host, "/srv/app/code", "/srv/app/code/.env", "A=1\n"),
		).rejects.toThrow(
			"Could not write /srv/app/code/.env: a directory is in its place. Remove that directory and deploy again.",
		);
		expect(scripts).toHaveLength(1);
		expect(scripts[0]).toContain(
			`if [ -d /srv/app/code/.env ] && [ ! -L /srv/app/code/.env ]; then rm -f "$tmp"; exit 8; fi`,
		);
	});
});
