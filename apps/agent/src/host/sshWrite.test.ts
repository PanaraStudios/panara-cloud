import { spawn } from "node:child_process";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, utils } from "ssh2";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SshHost } from "./ssh";

// See hostKey.test.ts: some generated ed25519 pairs can't be read back.
const keyPair = () => {
	for (;;) {
		const keys = utils.generateKeyPairSync("ed25519");
		const readable = [keys.private, keys.public].every(
			(text) => !(utils.parseKey(text) instanceof Error),
		);
		if (readable) return keys;
	}
};

const hostKeys = keyPair();
const clientKeys = keyPair();

// An SSH server that runs each command with `sh -c`, or, while `answer` is
// set, runs nothing and exits with that code. Either way it keeps the command.
let server: Server;
let port: number;
let answer: number | null = null;
const commands: string[] = [];

beforeAll(async () => {
	server = new Server({ hostKeys: [hostKeys.private] }, (client) => {
		client
			.on("authentication", (ctx) => ctx.accept())
			.on("ready", () => {
				client.on("session", (acceptSession) => {
					acceptSession().on("exec", (acceptExec, _reject, info) => {
						const channel = acceptExec();
						commands.push(info.command);
						if (answer !== null) {
							channel.exit(answer);
							channel.close();
							return;
						}
						const child = spawn("/bin/sh", ["-c", info.command], {
							stdio: ["pipe", "pipe", "pipe"],
						});
						child.stdout.on("data", (data) => channel.write(data));
						child.stderr.on("data", (data) => channel.stderr.write(data));
						child.stdin.on("error", () => {});
						channel.on("data", (data: Buffer) => child.stdin.write(data));
						channel.on("end", () => child.stdin.end());
						child.on("exit", (code) => {
							channel.exit(code ?? 1);
							channel.close();
						});
					});
				});
			})
			.on("error", () => {});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});

afterAll(() => {
	server.close();
});

const connect = (username: string) =>
	SshHost.connect({
		host: "127.0.0.1",
		port,
		username,
		privateKey: clientKeys.private,
	});

const sent = async (username: string, code: number, path: string) => {
	const host = await connect(username);
	answer = code;
	commands.length = 0;
	try {
		const outcome = await host.writeFile(path, "listen 80;\n").then(
			() => null,
			(error: Error) => error.message,
		);
		return { outcome, command: commands.join("\n") };
	} finally {
		answer = null;
		host.close();
	}
};

describe("the script SshHost.writeFile sends to the server", () => {
	const path = "/etc/panara-cloud/applications/shop-abc/files/app.conf";

	test("renames onto the path itself, never into a directory the path leads to", async () => {
		const { outcome, command } = await sent("root", 0, path);
		expect(outcome).toBeNull();
		expect(command).toContain(`mv -fT "$tmp" ${path}`);
		expect(command).not.toMatch(/mv -f "\$tmp"/);
	});

	test("a user who is not root does the same through sudo", async () => {
		const { command } = await sent("deploy", 0, path);
		expect(command).toContain(`sudo mv -fT "$tmp" ${path}`);
		expect(command).toContain(
			`if sudo test -d ${path} && ! sudo test -L ${path}; then exit 8; fi`,
		);
	});

	test("a directory in the file's place is reported in plain words", async () => {
		const { outcome, command } = await sent("root", 8, path);
		expect(outcome).toBe(
			`Could not write ${path}: a directory is in its place. Remove that directory and try again.`,
		);
		expect(command).toContain(
			`if test -d ${path} && ! test -L ${path}; then exit 8; fi`,
		);
	});

	test("any other failure is the command error it was", async () => {
		const { outcome } = await sent("root", 1, path);
		expect(outcome).toMatch(/^Command failed with exit code 1: mkdir -p /);
	});
});

// `mv -T` is GNU and BusyBox mv, which the servers run; macOS has no such flag.
describe.skipIf(process.platform !== "linux")(
	"SshHost.writeFile in a folder a container can write to",
	() => {
		const setup = () => {
			const root = mkdtempSync(join(tmpdir(), "panara-cloud-ssh-write-"));
			const files = join(root, "files");
			const outside = join(root, "outside");
			mkdirSync(files);
			mkdirSync(outside);
			return { files, outside };
		};

		test("writes the file, creating its folder", async () => {
			const { files } = setup();
			const host = await connect("root");
			try {
				const target = join(files, "conf", "app.conf");
				await host.writeFile(target, "listen 80;\n", 0o600);
				expect(readFileSync(target, "utf8")).toBe("listen 80;\n");
				expect(lstatSync(target).mode & 0o777).toBe(0o600);
				await host.writeFile(target, "listen 81;\n");
				expect(readFileSync(target, "utf8")).toBe("listen 81;\n");
				expect(readdirSync(join(files, "conf"))).toEqual(["app.conf"]);
			} finally {
				host.close();
			}
		});

		test("replaces a symlink to a directory planted at the file's own path", async () => {
			const { files, outside } = setup();
			const host = await connect("root");
			try {
				const target = join(files, "app.conf");
				symlinkSync(outside, target);
				await host.writeFile(target, "listen 80;\n");
				expect(readdirSync(outside)).toEqual([]);
				expect(lstatSync(target).isFile()).toBe(true);
				expect(readFileSync(target, "utf8")).toBe("listen 80;\n");
			} finally {
				host.close();
			}
		});

		test("refuses a directory in the file's place and leaves nothing behind", async () => {
			const { files } = setup();
			const host = await connect("root");
			try {
				const target = join(files, "app.conf");
				mkdirSync(target);
				await expect(host.writeFile(target, "listen 80;\n")).rejects.toThrow(
					`Could not write ${target}: a directory is in its place. Remove that directory and try again.`,
				);
				expect(readdirSync(target)).toEqual([]);
				expect(readdirSync(files)).toEqual(["app.conf"]);
			} finally {
				host.close();
			}
		});
	},
);
