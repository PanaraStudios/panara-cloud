import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect } from "vitest";
import type { ExecOptions, ExecResult, Host } from "../host/types";

// Pins generated scripts, configs and request bodies byte for byte. Each case
// keeps a SHA-256 digest in a JSON file beside the test rather than the text,
// so long scripts don't bury the tests that read them.
//   PC_GOLDEN=update       records the current digests
//   PC_GOLDEN_DIR=<dir>    also writes every text there, to diff two runs
export const goldenFile = (path: string) => {
	const stored: Record<string, string> = existsSync(path)
		? JSON.parse(readFileSync(path, "utf8"))
		: {};
	const seen: Record<string, string> = {};
	const updating = process.env.PC_GOLDEN === "update";
	afterAll(() => {
		if (!updating) return;
		const sorted = Object.fromEntries(
			Object.entries(seen).sort(([a], [b]) => a.localeCompare(b)),
		);
		writeFileSync(path, `${JSON.stringify(sorted, null, "\t")}\n`);
	});
	return (name: string, value: unknown) => {
		const text =
			typeof value === "string" ? value : JSON.stringify(value, sortKeys, 2);
		const digest = createHash("sha256").update(text).digest("hex");
		if (seen[name] && seen[name] !== digest) {
			throw new Error(`golden "${name}" was given two different texts`);
		}
		seen[name] = digest;
		const dir = process.env.PC_GOLDEN_DIR;
		if (dir) {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, `${name}.txt`), text);
		}
		if (!updating) expect(digest, `golden "${name}"`).toBe(stored[name]);
	};
};

// Objects compare by content, not by the order their keys were set in.
const sortKeys = (_key: string, value: unknown) =>
	value && typeof value === "object" && !Array.isArray(value)
		? Object.fromEntries(
				Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
			)
		: value;

type Reply = string | ExecResult;

// A host that records every command and answers from `reply`.
export const recordingHost = (
	reply: (command: string, options?: ExecOptions) => Reply = () => "",
) => {
	const commands: string[] = [];
	const answer = (command: string, options?: ExecOptions): ExecResult => {
		commands.push(command);
		const result = reply(command, options);
		return typeof result === "string" ? { code: 0, output: result } : result;
	};
	const host: Host = {
		kind: "ssh",
		label: "test",
		exec: async (command, options) => answer(command, options),
		run: async (command, options) => answer(command, options).output,
		writeFile: async (path, content) => {
			commands.push(`writeFile ${path}\n${content}`);
		},
		readFile: async () => null,
		docker: () => {
			throw new Error("no Docker on the recording host");
		},
		close: () => {},
	};
	return { host, commands };
};

export type DockerCall = { call: string; args: unknown[] };

// A Dockerode stand-in that records every call. `getX(id)` lookups return a
// handle whose methods record as `getX(id).method`; every other call resolves
// to what `respond` returns, and rejects when that is an Error.
export const recordingDocker = (
	respond: (call: string, args: unknown[]) => unknown = () => undefined,
) => {
	const calls: DockerCall[] = [];
	const node = (path: string): unknown =>
		new Proxy(() => {}, {
			get: (_target, key) =>
				key === "then"
					? undefined
					: node(path ? `${path}.${String(key)}` : String(key)),
			apply: (_target, _this, args: unknown[]) => {
				if (/^get[A-Z]\w*$/.test(path)) return node(`${path}(${args[0]})`);
				calls.push({ call: path, args });
				const result = respond(path, args);
				return result instanceof Error
					? Promise.reject(result)
					: Promise.resolve(result);
			},
		});
	return { docker: node("") as import("dockerode"), calls };
};

export const dockerError = (statusCode: number) =>
	Object.assign(new Error(`HTTP ${statusCode}`), { statusCode });
