#!/usr/bin/env node
// Uses Panara Cloud sandboxes with an API key. No dependencies (Node 22+).
// See "Sandboxes from a script" in docs/api.md.
//
//   export PANARA_CLOUD_URL=https://panel.example.com
//   export PANARA_CLOUD_API_KEY=pnr_...
//   export PANARA_CLOUD_SANDBOX_ID=$(node scripts/sandbox.mjs create --template python)
//   node scripts/sandbox.mjs put ./main.py /home/user/main.py
//   node scripts/sandbox.mjs exec "python3 main.py"
//   node scripts/sandbox.mjs get /home/user/out.txt ./out.txt
//   node scripts/sandbox.mjs kill

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const USAGE = `Usage: node scripts/sandbox.mjs <command> [options]

  create [--template <name>] [--image <ref>] [--timeout-ms <ms>]
                               create a sandbox, wait until it runs, print its id
  exec "<command>" [--timeout-ms <ms>] [--cwd <dir>]
                               run a shell command; streams its output and exits
                               with its exit code
  put <local> <remote>         upload a file (at most 10 MB)
  get <remote> <local>         download a file (at most 10 MB)
  kill                         stop the sandbox

Every command but create acts on --sandbox <id> or PANARA_CLOUD_SANDBOX_ID.
Environment: PANARA_CLOUD_URL (the panel's address), PANARA_CLOUD_API_KEY.`;

class UsageError extends Error {}

const env = (name) => {
	const value = process.env[name]?.trim();
	if (!value) throw new UsageError(`${name} is not set`);
	return value;
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// The key travels in a header, so it goes only over https (or to this
// machine) and never follows a redirect to another host.
const panelUrl = () => {
	const url = new URL(env("PANARA_CLOUD_URL").replace(/\/+$/, "/"));
	if (url.protocol !== "https:" && !LOCAL_HOSTS.has(url.hostname)) {
		throw new UsageError("PANARA_CLOUD_URL must start with https://");
	}
	return url;
};

const call = async (name, args = {}) => {
	const response = await fetch(new URL(`api/v1/call/${name}`, panelUrl()), {
		method: "POST",
		redirect: "error",
		headers: {
			"x-api-key": env("PANARA_CLOUD_API_KEY"),
			"Content-Type": "application/json",
		},
		body: JSON.stringify(args),
	});
	const body = await response.json().catch(() => ({}));
	if (!response.ok) {
		throw new Error(`${name}: ${body.error ?? `HTTP ${response.status}`}`);
	}
	return body.data;
};

const me = async () => {
	const response = await fetch(new URL("api/v1/me", panelUrl()), {
		redirect: "error",
		headers: { "x-api-key": env("PANARA_CLOUD_API_KEY") },
	});
	const body = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
	return body;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const create = async ({ template, image, timeoutMs }) => {
	const { organizationId } = await me();
	const { sandboxId } = await call("live.sandboxes.create", {
		organizationId,
		...(image ? { image } : { template: template ?? "base" }),
		...(timeoutMs ? { timeoutMs: Number(timeoutMs) } : {}),
	});
	const giveUp = Date.now() + 5 * 60 * 1000;
	while (Date.now() < giveUp) {
		const sandbox = await call("live.sandboxes.get", { sandboxId });
		if (sandbox?.status === "running") return sandboxId;
		if (sandbox?.status !== "creating") {
			throw new Error(
				`Sandbox ${sandboxId} is ${sandbox?.status ?? "gone"}${sandbox?.error ? `: ${sandbox.error}` : ""}`,
			);
		}
		await sleep(1000);
	}
	throw new Error(`Sandbox ${sandboxId} did not start in 5 minutes`);
};

// One live session per command. The token in its URL is single-use and
// must be redeemed within a minute; the session runs exec and file
// operations on this sandbox only.
const connect = async (sandboxId) => {
	const opened = await call("live.sandboxes.openSession", { sandboxId });
	const base = panelUrl();
	const url = new URL(opened.url ?? new URL(opened.path.slice(1), base));
	url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
	// The agent accepts connections from the panel's origin only (it is
	// a browser endpoint too); a non-browser client sends it explicitly.
	const ws = new WebSocket(url, { headers: { Origin: base.origin } });
	const handlers = new Map();
	let fail = () => {};
	const closed = new Promise((_, reject) => {
		fail = reject;
	});
	closed.catch(() => {});
	await new Promise((resolve, reject) => {
		ws.addEventListener("error", () =>
			reject(new Error("Could not connect to the live endpoint")),
		);
		ws.addEventListener("close", (event) => {
			const error = new Error(
				`Session closed (${event.code}${event.reason ? `: ${event.reason}` : ""})`,
			);
			reject(error);
			fail(error);
		});
		ws.addEventListener("message", (event) => {
			const message = JSON.parse(String(event.data));
			if (message.type === "ready") resolve();
			else if (message.type === "error") reject(new Error(message.message));
			else if (message.id) handlers.get(message.id)?.(message);
		});
	});
	let next = 0;
	const request = (op, payload, onMessage) =>
		Promise.race([
			new Promise((resolve, reject) => {
				const id = String(++next);
				handlers.set(id, (message) => {
					if (message.type === "result") {
						handlers.delete(id);
						if (message.ok) resolve(message.data);
						else reject(new Error(message.error));
					} else if (message.type === "exit") {
						handlers.delete(id);
						resolve(message);
					} else onMessage?.(message);
				});
				ws.send(JSON.stringify({ type: op, id, ...payload }));
			}),
			closed,
		]);
	return { request, close: () => ws.close() };
};

const exec = async (sandboxId, cmd, { timeoutMs, cwd }) => {
	const session = await connect(sandboxId);
	try {
		const exit = await session.request(
			"exec",
			{
				cmd,
				...(cwd ? { cwd } : {}),
				...(timeoutMs ? { timeoutMs: Number(timeoutMs) } : {}),
			},
			(message) => {
				if (message.type === "stdout") process.stdout.write(message.data);
				if (message.type === "stderr") process.stderr.write(message.data);
			},
		);
		if (exit.timedOut) process.stderr.write("[timed out]\n");
		if (exit.truncated) process.stderr.write("[output truncated]\n");
		return exit.code ?? 1;
	} finally {
		session.close();
	}
};

const put = async (sandboxId, local, remote) => {
	const content = await readFile(local);
	const session = await connect(sandboxId);
	try {
		const result = await session.request("writeFile", {
			path: remote,
			content: content.toString("base64"),
			encoding: "base64",
		});
		process.stderr.write(`wrote ${result.size} bytes to ${result.path}\n`);
	} finally {
		session.close();
	}
};

const get = async (sandboxId, remote, local) => {
	const session = await connect(sandboxId);
	try {
		const file = await session.request("readFile", {
			path: remote,
			encoding: "base64",
		});
		await writeFile(local, Buffer.from(file.content, "base64"));
		process.stderr.write(`read ${file.size} bytes from ${file.path}\n`);
	} finally {
		session.close();
	}
};

const main = async () => {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			sandbox: { type: "string" },
			template: { type: "string" },
			image: { type: "string" },
			"timeout-ms": { type: "string" },
			cwd: { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	});
	const [command, ...rest] = positionals;
	if (values.help || !command) {
		console.log(USAGE);
		return 0;
	}
	const expect = (count) => {
		if (rest.length !== count) throw new UsageError(USAGE);
		return rest;
	};
	const sandboxId = () => values.sandbox ?? env("PANARA_CLOUD_SANDBOX_ID");
	switch (command) {
		case "create":
			expect(0);
			console.log(
				await create({
					template: values.template,
					image: values.image,
					timeoutMs: values["timeout-ms"],
				}),
			);
			return 0;
		case "exec":
			return await exec(sandboxId(), expect(1)[0], {
				timeoutMs: values["timeout-ms"],
				cwd: values.cwd,
			});
		case "put":
			await put(sandboxId(), ...expect(2));
			return 0;
		case "get":
			await get(sandboxId(), ...expect(2));
			return 0;
		case "kill":
			expect(0);
			await call("live.sandboxes.kill", { sandboxId: sandboxId() });
			return 0;
		default:
			throw new UsageError(USAGE);
	}
};

// exitCode rather than exit(): output still queued for a pipe is written.
main().then(
	(code) => {
		process.exitCode = code;
	},
	(error) => {
		console.error(
			error instanceof UsageError ? error.message : `Error: ${error.message}`,
		);
		process.exitCode = error instanceof UsageError ? 2 : 1;
	},
);
