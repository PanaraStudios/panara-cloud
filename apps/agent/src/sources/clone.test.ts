import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { LocalHost } from "../host/local";
import type { ExecOptions, Host } from "../host/types";
import { buildCloneScript, cloneRepository } from "./clone";
import { dockerLogin } from "./docker";
import { redact } from "./redact";

const hasLfs = spawnSync("git", ["lfs", "version"]).status === 0;
// The LFS filter, for a machine where `git lfs install` was never run.
const LFS_FILTER = {
	GIT_CONFIG_COUNT: "2",
	GIT_CONFIG_KEY_0: "filter.lfs.process",
	GIT_CONFIG_VALUE_0: "git-lfs filter-process",
	GIT_CONFIG_KEY_1: "filter.lfs.required",
	GIT_CONFIG_VALUE_1: "true",
};

const USER = "x-access-token";
const PASSWORD = "ghs_SuperSecretToken1234567890";

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, {
		cwd,
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
			GIT_TERMINAL_PROMPT: "0",
		},
	})
		.toString()
		.trim();

// Smart-HTTP git server that demands basic auth, via git-http-backend (CGI).
const startServer = (root: string): Promise<Server> => {
	const expected = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`;
	const server = createServer((req, res) => {
		if (req.headers.authorization !== expected) {
			res.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' });
			res.end();
			return;
		}
		const url = new URL(req.url ?? "/", "http://localhost");
		const child = spawn("git", ["http-backend"], {
			env: {
				...process.env,
				GIT_PROJECT_ROOT: root,
				GIT_HTTP_EXPORT_ALL: "1",
				PATH_INFO: url.pathname,
				QUERY_STRING: url.search.slice(1),
				REQUEST_METHOD: req.method ?? "GET",
				CONTENT_TYPE: req.headers["content-type"] ?? "",
				HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
				HTTP_GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
				REMOTE_USER: USER,
			},
		});
		req.pipe(child.stdin);
		const chunks: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.on("close", () => {
			const output = Buffer.concat(chunks);
			const split = output.indexOf("\r\n\r\n");
			const head = output.subarray(0, split).toString();
			let status = 200;
			const headers: Record<string, string> = {};
			for (const line of head.split("\r\n")) {
				const [name, ...rest] = line.split(":");
				const value = rest.join(":").trim();
				if (name?.toLowerCase() === "status")
					status = Number.parseInt(value, 10);
				else if (name) headers[name] = value;
			}
			res.writeHead(status, headers);
			res.end(output.subarray(split + 4));
		});
	});
	return new Promise((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve(server)),
	);
};

describe("cloneRepository", () => {
	let dir: string;
	let server: Server;
	let base: string;
	let headSha: string;

	beforeAll(async () => {
		dir = mkdtempSync(join(tmpdir(), "panara-cloud-clone-test-"));
		const repos = join(dir, "repos");
		server = await startServer(repos);
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		const sub = join(dir, "sub");
		git(dir, "init", "-q", "-b", "main", sub);
		execFileSync("sh", ["-c", "echo sub > file.txt"], { cwd: sub });
		git(sub, "add", ".");
		git(sub, "commit", "-q", "-m", "sub commit");
		git(dir, "clone", "-q", "--bare", sub, join(repos, "sub.git"));

		const main = join(dir, "main");
		git(dir, "init", "-q", "-b", "main", main);
		execFileSync("sh", ["-c", "echo hello > README.md"], { cwd: main });
		git(main, "add", ".");
		// Added from disk, then pointed at the authenticated server.
		git(
			main,
			"-c",
			"protocol.file.allow=always",
			"submodule",
			"add",
			"-q",
			sub,
			"vendor/sub",
		);
		git(
			main,
			"config",
			"-f",
			".gitmodules",
			"submodule.vendor/sub.url",
			`${base}/sub.git`,
		);
		git(main, "add", ".gitmodules");
		git(main, "commit", "-q", "-m", "Initial commit\n\nWith a body");
		headSha = git(main, "rev-parse", "HEAD");
		git(dir, "clone", "-q", "--bare", main, join(repos, "main.git"));

		// A submodule served from the host's own disk.
		const local = join(dir, "local");
		git(dir, "init", "-q", "-b", "main", local);
		git(
			local,
			"-c",
			"protocol.file.allow=always",
			"submodule",
			"add",
			"-q",
			sub,
			"vendor/sub",
		);
		git(local, "commit", "-q", "-m", "local submodule");
		git(dir, "clone", "-q", "--bare", local, join(repos, "local.git"));

		const links = join(dir, "links");
		git(dir, "init", "-q", "-b", "main", links);
		execFileSync(
			"sh",
			[
				"-c",
				"echo services: > real.yml && ln -s /etc/passwd docker-compose.yml && ln -s real.yml alias.yml",
			],
			{ cwd: links },
		);
		git(links, "add", ".");
		git(links, "commit", "-q", "-m", "links");
		git(dir, "clone", "-q", "--bare", links, join(repos, "links.git"));
	}, 30_000);

	afterAll(() => {
		server?.close();
		rmSync(dir, { recursive: true, force: true });
	});

	const logger = () => {
		let text = "";
		return {
			log: {
				line: (t: string) => (text += `${t}\n`),
				append: (t: string) => (text += t),
			},
			text: () => text,
		};
	};

	test("clones a private repo and its submodules without persisting credentials", async () => {
		const { log, text } = logger();
		const dest = join(dir, "out", "code");
		const result = await cloneRepository(
			new LocalHost(),
			{
				url: `${base}/main.git`,
				branch: "main",
				submodules: true,
				credentials: { type: "basic", username: USER, password: PASSWORD },
				dest,
			},
			log,
		);
		expect(result).toEqual({
			commitSha: headSha,
			commitMessage: "Initial commit\n\nWith a body",
		});
		expect(readFileSync(join(dest, "vendor/sub/file.txt"), "utf8")).toBe(
			"sub\n",
		);
		const config = readFileSync(join(dest, ".git/config"), "utf8");
		expect(config).not.toContain(PASSWORD);
		expect(config).not.toContain("credential");
		expect(
			readFileSync(join(dest, ".git/modules/vendor/sub/config"), "utf8"),
		).not.toContain(PASSWORD);
		expect(text()).not.toContain(PASSWORD);
		expect(text()).toContain("Cloned commit");
	}, 30_000);

	test("the provider token is not sent to a submodule on another host", async () => {
		const seen: string[] = [];
		const other = createServer((req, res) => {
			seen.push(req.headers.authorization ?? "");
			res.writeHead(401, { "WWW-Authenticate": 'Basic realm="other"' });
			res.end();
		});
		await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
		try {
			const elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
			const work = join(dir, "elsewhere");
			git(dir, "init", "-q", "-b", "main", work);
			git(
				work,
				"-c",
				"protocol.file.allow=always",
				"submodule",
				"add",
				"-q",
				join(dir, "sub"),
				"vendor/sub",
			);
			git(
				work,
				"config",
				"-f",
				".gitmodules",
				"submodule.vendor/sub.url",
				`${elsewhere}/sub.git`,
			);
			git(work, "add", ".gitmodules");
			git(work, "commit", "-q", "-m", "submodule elsewhere");
			git(
				dir,
				"clone",
				"-q",
				"--bare",
				work,
				join(dir, "repos", "elsewhere.git"),
			);
			const { log } = logger();
			const error = await cloneRepository(
				new LocalHost(),
				{
					url: `${base}/elsewhere.git`,
					branch: "main",
					submodules: true,
					credentials: { type: "basic", username: USER, password: PASSWORD },
					dest: join(dir, "out", "elsewhere"),
				},
				log,
			).catch((e: Error) => e);
			expect(seen.length).toBeGreaterThan(0);
			expect(seen.join("\n")).not.toContain(
				Buffer.from(`${USER}:${PASSWORD}`).toString("base64"),
			);
			expect(String(error)).toContain(
				`The Git provider's credentials are only sent to ${base}.`,
			);
		} finally {
			other.close();
		}
	}, 30_000);

	test.skipIf(!hasLfs)(
		"an LFS server on another host that wants credentials fails the clone at once",
		async () => {
			const seen: string[] = [];
			const other = createServer((req, res) => {
				seen.push(req.headers.authorization ?? "");
				req.resume();
				res.writeHead(401, { "WWW-Authenticate": 'Basic realm="other"' });
				res.end();
			});
			await new Promise<void>((resolve) =>
				other.listen(0, "127.0.0.1", resolve),
			);
			Object.assign(process.env, LFS_FILTER);
			try {
				const elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
				const work = join(dir, "lfs-elsewhere");
				git(dir, "init", "-q", "-b", "main", work);
				writeFileSync(join(work, ".gitattributes"), "*.bin filter=lfs -text\n");
				writeFileSync(
					join(work, ".lfsconfig"),
					`[lfs]\n\turl = ${elsewhere}/lfs\n`,
				);
				writeFileSync(
					join(work, "big.bin"),
					`version https://git-lfs.github.com/spec/v1\noid sha256:${"ab".repeat(32)}\nsize 12\n`,
				);
				git(work, "add", ".");
				git(work, "commit", "-q", "-m", "lfs elsewhere");
				git(
					dir,
					"clone",
					"-q",
					"--bare",
					work,
					join(dir, "repos", "lfs-elsewhere.git"),
				);
				const { log } = logger();
				// Without an end of its own the clone is stopped here, and fails
				// the expectations below.
				const error = await cloneRepository(
					new LocalHost(),
					{
						url: `${base}/lfs-elsewhere.git`,
						branch: "main",
						credentials: { type: "basic", username: USER, password: PASSWORD },
						dest: join(dir, "out", "lfs-elsewhere"),
						signal: AbortSignal.timeout(10_000),
					},
					log,
				).catch((e: Error) => e);
				expect(String(error)).toContain(
					`The Git provider's credentials are only sent to ${base}.`,
				);
				expect(seen.length).toBeGreaterThan(0);
				expect(seen.length).toBeLessThan(5);
				expect(seen.join("\n")).not.toContain(
					Buffer.from(`${USER}:${PASSWORD}`).toString("base64"),
				);
			} finally {
				for (const name of Object.keys(LFS_FILTER)) delete process.env[name];
				// Ends a git-lfs that is still asking.
				other.closeAllConnections();
				other.close();
			}
		},
		30_000,
	);

	test("the credential helper is registered for the clone host only", () => {
		const script = (url: string) =>
			buildCloneScript({
				url,
				branch: "main",
				dest: "/tmp/x/code",
				credentials: { type: "basic", username: USER, password: PASSWORD },
			}).replace(/\\([:@])/g, "$1");
		const scoped = script("https://user@Git.Example.com:8443/o/r.git");
		expect(scoped).toContain(
			'-c credential.https://Git.Example.com:8443.helper="$helper" clone',
		);
		expect(scoped).not.toContain("credential.helper=$helper");
		expect(script("git@example.com:o/r.git")).not.toContain('="$helper"');
	});

	test("fails cleanly with wrong credentials and never echoes them", async () => {
		const { log, text } = logger();
		const wrong = "wrong-password-value";
		const error = await cloneRepository(
			new LocalHost(),
			{
				url: `${base}/main.git`,
				branch: "main",
				credentials: { type: "basic", username: USER, password: wrong },
				dest: join(dir, "out", "wrong"),
			},
			log,
		).catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect(String(error)).toMatch(/failed/);
		expect(String(error)).not.toContain(wrong);
		expect(text()).not.toContain(wrong);
	}, 30_000);

	test("secrets go to stdin, not into the command", async () => {
		let captured: { command: string; input?: string } | undefined;
		const fake = {
			kind: "local",
			label: "fake",
			exec: async (command: string, options?: ExecOptions) => {
				captured = { command, input: options?.input };
				return {
					code: 1,
					output: `fatal: https://${USER}:${PASSWORD}@example.com`,
				};
			},
		} as unknown as Host;
		const { log } = logger();
		const error = await cloneRepository(
			fake,
			{
				url: "https://example.com/o/r.git",
				branch: "main",
				credentials: { type: "basic", username: USER, password: PASSWORD },
				dest: "/tmp/panara-cloud-x/code",
			},
			log,
		).catch((e: Error) => e);
		expect(captured?.command).not.toContain(PASSWORD);
		expect(captured?.input).toBe(`${USER}\n${PASSWORD}\n`);
		expect(String(error)).not.toContain(PASSWORD);

		const key =
			"-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n";
		await cloneRepository(
			fake,
			{
				url: "git@example.com:o/r.git",
				branch: "main",
				credentials: { type: "ssh", privateKey: key },
				dest: "/tmp/panara-cloud-x/code",
			},
			log,
		).catch(() => {});
		expect(captured?.command).not.toContain("PRIVATE KEY");
		expect(captured?.input).toBe(`${Buffer.from(key).toString("base64")}\n`);
	});

	test("refuses local repositories and local submodules", async () => {
		const credentials = {
			type: "basic" as const,
			username: USER,
			password: PASSWORD,
		};
		for (const url of [join(dir, "main"), `file://${join(dir, "main")}`]) {
			const { log } = logger();
			await expect(
				cloneRepository(
					new LocalHost(),
					{ url, branch: "main", dest: join(dir, "out", "local-url") },
					log,
				),
			).rejects.toThrow(/transport 'file' not allowed/);
		}
		const { log } = logger();
		await expect(
			cloneRepository(
				new LocalHost(),
				{
					url: `${base}/local.git`,
					branch: "main",
					submodules: true,
					credentials,
					dest: join(dir, "out", "local-sub"),
				},
				log,
			),
		).rejects.toThrow(/transport 'file' not allowed/);
	}, 30_000);

	test("only https and ssh unless the source itself is http", () => {
		const script = (url: string) =>
			buildCloneScript({ url, branch: "main", dest: "/tmp/x/code" });
		expect(script("https://example.com/r.git")).toContain(
			"GIT_ALLOW_PROTOCOL=https:ssh\n",
		);
		expect(script("git@example.com:o/r.git")).toContain(
			"GIT_ALLOW_PROTOCOL=https:ssh\n",
		);
		expect(script("http://gitea.internal/r.git")).toContain(
			"GIT_ALLOW_PROTOCOL=https:ssh:http\n",
		);
		expect(script("ext::sh -c touch% /tmp/pwned")).toContain(
			"GIT_ALLOW_PROTOCOL=https:ssh\n",
		);
		expect(script("https://example.com/r.git")).toContain(
			"-c protocol.file.allow=never",
		);
	});

	test("drops committed symlinks that leave the checkout", async () => {
		const { log, text } = logger();
		const dest = join(dir, "out", "links");
		await cloneRepository(
			new LocalHost(),
			{
				url: `${base}/links.git`,
				branch: "main",
				credentials: { type: "basic", username: USER, password: PASSWORD },
				dest,
			},
			log,
		);
		expect(existsSync(join(dest, "docker-compose.yml"))).toBe(false);
		expect(readFileSync(join(dest, "alias.yml"), "utf8")).toBe("services:\n");
		expect(text()).toContain("docker-compose.yml: it points outside");
	}, 30_000);

	test("refuses dangerous destinations", () => {
		for (const dest of ["/", "/etc", "relative/path", "/tmp/../etc/x"]) {
			expect(() =>
				buildCloneScript({ url: "https://x/y.git", branch: "main", dest }),
			).toThrow(/Refusing/);
		}
	});
});

describe("the clone's output", () => {
	const MARKED = "---PANARA-COMMIT---\nabc123\nthe message\n";
	const run = async (chunks: string[]) => {
		let logged = "";
		const host = {
			exec: async (_script: string, options: ExecOptions = {}) => {
				for (const chunk of chunks) options.onOutput?.(chunk);
				return { code: 0, output: MARKED };
			},
		} as unknown as Host;
		const result = await cloneRepository(
			host,
			{ url: "https://example.com/a.git", branch: "main", dest: "/srv/x" },
			{
				line: () => {},
				append: (text) => {
					logged += text;
				},
			},
		);
		return { result, logged };
	};

	test("is logged up to the commit marker, wherever a chunk ends", async () => {
		const text = `remote: Counting objects\nReceiving objects: 100%\n${MARKED}`;
		const progress = text.slice(0, text.indexOf("---PANARA"));
		for (let cut = 1; cut < text.length; cut++) {
			const { result, logged } = await run([
				text.slice(0, cut),
				text.slice(cut),
			]);
			expect(result).toEqual({
				commitSha: "abc123",
				commitMessage: "the message",
			});
			// A marker cut in two shows its first part, as before; never the
			// commit that follows it.
			expect(logged.startsWith(progress.slice(0, cut))).toBe(true);
			expect(logged.length).toBeLessThan(progress.length + 19);
			expect(logged).not.toContain("abc123");
		}
		const single = await run(text.split(""));
		expect(single.logged.startsWith(progress)).toBe(true);
		expect(single.logged).not.toContain("abc123");
	});

	// The repository's owner decides how much a clone prints. All of it used
	// to be kept and searched again on every chunk: this much took 8 s.
	test("costs the same per chunk however much came before", async () => {
		const chunk = `remote: ${"ab ".repeat(10_920)}\n`;
		const chunks = Array<string>(1000).fill(chunk);
		const started = performance.now();
		const { result, logged } = await run([
			...chunks,
			"---PANARA-",
			"COMMIT---\nabc123\nthe message\n",
		]);
		expect(performance.now() - started).toBeLessThan(2000);
		expect(result.commitSha).toBe("abc123");
		expect(logged.length).toBe(1000 * chunk.length + "---PANARA-".length);
	});
});

describe("dockerLogin", () => {
	test("passes the password on stdin and scrubs it from errors", async () => {
		let captured: { command: string; input?: string } | undefined;
		const fake = {
			exec: async (command: string, options?: ExecOptions) => {
				captured = { command, input: options?.input };
				return { code: 1, output: "Error: unauthorized for hunter2-secret" };
			},
		} as unknown as Host;
		const error = await dockerLogin(fake, {
			registryUrl: "ghcr.io",
			username: "AWS",
			password: "hunter2-secret",
		}).catch((e: Error) => e);
		expect(captured?.command).toBe(
			"docker login ghcr.io --username AWS --password-stdin",
		);
		expect(captured?.input).toBe("hunter2-secret");
		expect(String(error)).toContain("unauthorized for ***");
	});

	test("omits the registry for Docker Hub", async () => {
		let command = "";
		const fake = {
			exec: async (c: string) => {
				command = c;
				return { code: 0, output: "Login Succeeded" };
			},
		} as unknown as Host;
		await dockerLogin(fake, {
			registryUrl: "",
			username: "me",
			password: "pw-1234",
		});
		expect(command).toBe("docker login --username me --password-stdin");
	});
});

test("redact scrubs URL userinfo and listed secrets", () => {
	expect(
		redact("https://user:tok@github.com/a.git and tok-123456", ["tok-123456"]),
	).toBe("https://***@github.com/a.git and ***");
});

test("redact leaves text without userinfo alone", () => {
	for (const [text, expected] of [
		["https://github.com/a/b.git", "https://github.com/a/b.git"],
		["git+ssh://git@host:22/a.git", "git+ssh://***@host:22/a.git"],
		["HTTPS://u:p@h/x http://u2@h2/y", "HTTPS://***@h/x http://***@h2/y"],
		["https://host/path@v2 mail a@b.c", "https://host/path@v2 mail a@b.c"],
		["https://host:8080/x@y", "https://host:8080/x@y"],
		["time 12:30://", "time 12:30://"],
	] as const) {
		expect(redact(text)).toBe(expected);
	}
});

// A clone prints what its Git server sends, and each chunk of it is
// redacted on the agent's event loop. The pattern that started at the
// scheme took 1 s for 32 KiB of letters and four times more per doubling.
test("redact takes time in proportion to the text, whatever it is made of", () => {
	const size = 1024 * 1024;
	for (const text of [
		"remote: ".padEnd(size, "x"),
		"https://".padEnd(size, "x"),
		"https://user:".padEnd(size, "x"),
		"https://user:".padEnd(size, ":"),
		"https://a:b".repeat(size / 11),
		"a://".repeat(size / 4),
		"x.y-z+".repeat(size / 6),
	]) {
		const started = performance.now();
		expect(redact(text, ["not-in-the-text"])).toBe(text);
		expect(performance.now() - started, text.slice(0, 24)).toBeLessThan(1000);
	}
	const tail = `${"x".repeat(size)} https://u:p@h/x`;
	expect(redact(tail).endsWith(" https://***@h/x")).toBe(true);
});
