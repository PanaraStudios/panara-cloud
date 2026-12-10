import { describe, expect, test } from "vitest";
import { parse, stringify } from "yaml";
import { MAX_YAML_CHARS, parseYaml, YamlLimitError } from "./boundedYaml";

// Generous for a loaded machine. Without the bound the refused inputs take
// from a minute to longer than anyone would wait, and the large honest ones
// take minutes where they now take well under a second.
const QUICK_MS = 2000;
const LINEAR_MS = 5000;

const timed = (run: () => unknown) => {
	const started = performance.now();
	let error: unknown;
	let value: unknown;
	try {
		value = run();
	} catch (caught) {
		error = caught;
	}
	return { value, error, ms: performance.now() - started };
};

// Level i merges level i-1 `width` times, so the file grows by one short
// line per level and what it expands to grows by `width` times.
const mergeChain = (levels: number, width = 2) => {
	const lines = ["services: {}", "l0: &l0 {a: 1}"];
	for (let i = 1; i <= levels; i++) {
		const sources = Array(width)
			.fill(`*l${i - 1}`)
			.join(", ");
		lines.push(`l${i}: &l${i} {<<: [${sources}]}`);
	}
	return `${lines.join("\n")}\n`;
};

const sharedBlock = (services: number) => {
	const lines = [
		"x-logging: &logging",
		"  driver: json-file",
		"  options: {max-size: 10m, max-file: '3'}",
		"x-common: &common",
		"  restart: unless-stopped",
		"  logging: *logging",
		"  networks: [internal]",
		"  environment: &env",
		"    TZ: UTC",
		"    LOG_LEVEL: info",
		"  deploy:",
		"    resources:",
		"      limits: {cpus: '0.5', memory: 256M}",
		"services:",
	];
	for (let i = 0; i < services; i++) {
		lines.push(
			`  app${i}:`,
			"    <<: *common",
			`    image: registry.example.com/app${i}:1.0`,
			"    environment:",
			"      <<: *env",
			`      NAME: app${i}`,
		);
	}
	lines.push("networks:", "  internal: {}");
	return `${lines.join("\n")}\n`;
};

const HONEST: Record<string, string> = {
	sharedBlockIn30Services: sharedBlock(30),
	mergeList:
		"a: &a {x: 1, y: 1}\nb: &b {y: 2, z: 2}\nservices:\n  web:\n    <<: [*a, *b]\n    z: 3\n",
	mergeOfAMerge:
		"base: &base {image: alpine, restart: always}\nmid: &mid\n  <<: *base\n  restart: 'no'\nservices:\n  web: {<<: *mid, ports: ['80']}\n  api: {<<: *mid}\n",
	explicitKeyBeforeMerge:
		"d: &d {image: one, user: root}\nservices:\n  web:\n    image: two\n    <<: *d\n",
	inlineMergeSource:
		"services:\n  web:\n    <<: {image: alpine}\n    user: app\n",
	aliasToAnAnchoredList:
		"lists: &both [&a {x: 1}, &b {y: 2}]\nservices:\n  web:\n    <<: *both\n",
	plainAliasesShareOneValue:
		"env: &env [A=1, B=2]\nservices:\n  web: {environment: *env}\n  api: {environment: *env}\n",
	anchoredScalar:
		"tag: &tag '1.2.3'\nservices:\n  web: {image: !!str app, labels: {v: *tag}}\n",
	anchorNamedTwice:
		"a: &x {image: one}\nb: &x {image: two}\nservices:\n  web: {<<: *x}\n",
	anchorDefinedInAMergeValue:
		"services:\n  web:\n    <<: &m {image: alpine}\n  api: *m\n",
	quotedMergeKeyIsAPlainKey: "a: &a {x: 1}\nb:\n  '<<': *a\n",
	mergeKeyTwiceInOneMap: "a: &a {x: 1}\nb: &b {y: 2}\nc:\n  <<: *a\n  <<: *b\n",
	keysThatAreNotStrings: "80: a\ntrue: b\n~: c\n1.5: d\n? e\n: f\n",
	aliasToAScalarAsAKey:
		"name: &name web\nservices:\n  *name : {image: alpine}\n",
	emptyFile: "",
	onlyAComment: "# nothing here\n",
};

describe("parseYaml reads honest files exactly as the library does", () => {
	for (const [name, text] of Object.entries(HONEST)) {
		for (const merge of [true, false]) {
			test(`${name}, merge ${merge}`, () => {
				let theirs: unknown;
				try {
					theirs = parse(text, { merge, maxAliasCount: -1 });
				} catch {
					// Without merge keys two `<<` in one map are a repeated key.
					expect(() => parseYaml(text, { merge })).toThrow();
					return;
				}
				const ours = parseYaml(text, { merge });
				expect(ours).toEqual(theirs);
				// Key order, and which values are one shared object, also match.
				expect(JSON.stringify(ours)).toBe(JSON.stringify(theirs));
				expect(stringify(ours)).toBe(stringify(theirs));
			});
		}
	}

	test("a block shared by 30 services is merged into each of them", () => {
		const spec = parseYaml(sharedBlock(30), { merge: true }) as {
			services: Record<string, Record<string, unknown>>;
		};
		expect(Object.keys(spec.services)).toHaveLength(30);
		expect(spec.services.app29).toEqual({
			restart: "unless-stopped",
			logging: {
				driver: "json-file",
				options: { "max-size": "10m", "max-file": "3" },
			},
			networks: ["internal"],
			environment: { TZ: "UTC", LOG_LEVEL: "info", NAME: "app29" },
			deploy: { resources: { limits: { cpus: "0.5", memory: "256M" } } },
			image: "registry.example.com/app29:1.0",
		});
	});

	test("a block shared by 1000 services is nowhere near the limit", () => {
		const { value, error, ms } = timed(() =>
			parseYaml(sharedBlock(1000), { merge: true }),
		);
		expect(error).toBeUndefined();
		expect(Object.keys((value as { services: object }).services)).toHaveLength(
			1000,
		);
		expect(ms).toBeLessThan(LINEAR_MS);
	});

	test("an anchor may be used more than 100 times", () => {
		const lines = ["env: &env [A=1]", "services:"];
		for (let i = 0; i < 500; i++) lines.push(`  s${i}: {environment: *env}`);
		const spec = parseYaml(lines.join("\n"), { merge: true }) as {
			services: Record<string, { environment: string[] }>;
		};
		expect(spec.services.s499?.environment).toEqual(["A=1"]);
	});

	// The densest files there are: a value, or a mapping with a key, every
	// two or four characters, up to the size limit.
	test("a file with no anchors is never refused for what it expands to", () => {
		const strings = `[${"a,".repeat(MAX_YAML_CHARS / 2 - 1)}]`;
		expect(strings.length).toBe(MAX_YAML_CHARS);
		expect(parseYaml(strings, { merge: true })).toHaveLength(
			MAX_YAML_CHARS / 2 - 1,
		);
		const maps = `[${"{a},".repeat(MAX_YAML_CHARS / 4 - 1)}{}]`;
		expect(maps.length).toBe(MAX_YAML_CHARS);
		expect(parseYaml(maps, { merge: true })).toHaveLength(MAX_YAML_CHARS / 4);
	}, 60_000);
});

describe("parseYaml refuses a file that expands without bound", () => {
	const EXPANDS =
		"Once its anchors and merge keys (<<) are written out, the file is larger than 512 KiB, the largest YAML file the panel reads. Repeat fewer or smaller blocks, or nest fewer anchors inside each other.";

	// 18 levels first: if the bound is ever lost that takes about a minute
	// and fails here, where 40 levels would never return.
	test.each([
		[18, 2],
		[40, 2],
		[12, 4],
		[400, 3],
	])("merge keys nested %i levels deep, %i at a time", (levels, width) => {
		const text = mergeChain(levels, width);
		expect(text.length).toBeLessThan(16 * 1024);
		const { error, ms } = timed(() => parseYaml(text, { merge: true }));
		expect(error).toBeInstanceOf(YamlLimitError);
		expect((error as Error).message).toBe(EXPANDS);
		expect(ms).toBeLessThan(QUICK_MS);
	});

	test("plain aliases nested the same way", () => {
		const lines = ["l0: &l0 [a, a]"];
		for (let i = 1; i <= 40; i++) {
			lines.push(`l${i}: &l${i} [*l${i - 1}, *l${i - 1}]`);
		}
		for (const merge of [true, false]) {
			const { error, ms } = timed(() => parseYaml(lines.join("\n"), { merge }));
			expect(error).toBeInstanceOf(YamlLimitError);
			expect((error as Error).message).toBe(EXPANDS);
			expect(ms).toBeLessThan(QUICK_MS);
		}
	});

	test("one long value repeated by alias or by merge key", () => {
		const long = "x".repeat(100_000);
		const aliased = [`long: &long ${long}`, "list:"];
		const merged = [`block: &block {text: ${long}}`];
		for (let i = 0; i < 20; i++) {
			aliased.push("- *long");
			merged.push(`m${i}: {<<: *block}`);
		}
		for (const lines of [aliased, merged]) {
			const { error, ms } = timed(() =>
				parseYaml(lines.join("\n"), { merge: true }),
			);
			expect(error).toBeInstanceOf(YamlLimitError);
			expect((error as Error).message).toBe(EXPANDS);
			expect(ms).toBeLessThan(QUICK_MS);
		}
		expect(
			parseYaml(aliased.slice(0, 7).join("\n"), { merge: true }),
		).toMatchObject({ list: [long, long, long, long, long] });
	});

	test("a merge chain just under the limit still parses", () => {
		const { value, error, ms } = timed(() =>
			parseYaml(mergeChain(16), { merge: true }),
		);
		expect(error).toBeUndefined();
		expect((value as { l16: unknown }).l16).toEqual({ a: 1 });
		expect(ms).toBeLessThan(QUICK_MS);
	});

	test("a file over the size limit is refused before it is read", () => {
		const { error, ms } = timed(() =>
			parseYaml(`a: ${"x".repeat(MAX_YAML_CHARS)}`, { merge: true }),
		);
		expect(error).toBeInstanceOf(YamlLimitError);
		expect((error as Error).message).toBe(
			"The file is larger than 512 KiB, the largest YAML file the panel reads.",
		);
		expect(ms).toBeLessThan(100);
	});

	test("an anchor used inside itself", () => {
		expect(() => parseYaml("a: &a {<<: *a}", { merge: true })).toThrow(
			"The anchor &a is used inside itself",
		);
		expect(() => parseYaml("a: &a [*a]", { merge: false })).toThrow(
			"The anchor &a is used inside itself",
		);
	});
});

describe("parseYaml stays linear where the library is not", () => {
	test("thousands of merge keys onto one block", () => {
		const lines = ["a: &a {k: v}"];
		for (let i = 0; i < 8000; i++) lines.push(`y${i}: {<<: *a}`);
		const { value, error, ms } = timed(() =>
			parseYaml(lines.join("\n"), { merge: true }),
		);
		expect(error).toBeUndefined();
		expect((value as Record<string, unknown>).y7999).toEqual({ k: "v" });
		expect(ms).toBeLessThan(LINEAR_MS);
	});

	test("thousands of aliases", () => {
		const lines = ["a: &a x", "list:"];
		for (let i = 0; i < 50_000; i++) lines.push("- *a");
		const { value, error, ms } = timed(() =>
			parseYaml(lines.join("\n"), { merge: false }),
		);
		expect(error).toBeUndefined();
		expect((value as { list: string[] }).list).toHaveLength(50_000);
		expect(ms).toBeLessThan(LINEAR_MS);
	});

	test("thousands of keys in one mapping", () => {
		const lines: string[] = [];
		for (let i = 0; i < 20_000; i++) lines.push(`k${i}: 1`);
		const { value, error, ms } = timed(() =>
			parseYaml(lines.join("\n"), { merge: true }),
		);
		expect(error).toBeUndefined();
		expect(Object.keys(value as object)).toHaveLength(20_000);
		expect(ms).toBeLessThan(LINEAR_MS);
	});

	// The library writes a key that is a mapping or a sequence back out as
	// text, and goes over every anchor in the document each time. This is the
	// most of both that fits in the size limit.
	test("thousands of keys that are sequences beside thousands of anchors", () => {
		const anchors = Array(Math.floor(MAX_YAML_CHARS / 10) - 2).fill("&a 0");
		const keys = Array(Math.floor(MAX_YAML_CHARS / 8) - 2).fill("[]:");
		const text = `{a: [${anchors.join(",")}],${keys.join(",")}}`;
		expect(text.length).toBeLessThanOrEqual(MAX_YAML_CHARS);
		expect(text.length).toBeGreaterThan(MAX_YAML_CHARS - 64);
		const { error, ms } = timed(() => parseYaml(text, { merge: true }));
		expect(String(error)).toContain("Map keys must be plain values");
		expect(ms).toBeLessThan(LINEAR_MS);
	}, 300_000);
});

describe("parseYaml still refuses what is not valid YAML", () => {
	test("a key written twice, with its line", () => {
		expect(() =>
			parseYaml("services:\n  web:\n    image: a\n    image: b\n", {
				merge: true,
			}),
		).toThrow("Map keys must be unique: image is repeated on line 4");
		expect(() => parseYaml("{a: 1, a: 2}", { merge: false })).toThrow(
			"Map keys must be unique: a is repeated on line 1",
		);
	});

	// Compose takes no such key either, and the library is not linear in them.
	test("a key that is a mapping or a sequence, with its line", () => {
		for (const text of [
			"services:\n  ? [a, b]\n  : 1\n",
			"services:\n  {a: 1}: 1\n",
			"x: &x [a]\nservices:\n  *x : 1\n",
			"x: &x {a: 1}\nservices:\n  ? *x\n",
		]) {
			for (const merge of [true, false]) {
				expect(() => parseYaml(text, { merge })).toThrow(
					`Map keys must be plain values: the key on line ${text.startsWith("x") ? 3 : 2} is a mapping, a sequence or binary data`,
				);
			}
		}
		expect(() =>
			parseYaml("%YAML 1.1\n---\n!!binary aGVsbG8=: 1\n", { merge: true }),
		).toThrow("Map keys must be plain values");
	});

	test("an alias with no anchor", () => {
		expect(() => parseYaml("a: *missing", { merge: true })).toThrow(
			/Unresolved alias/,
		);
		expect(() => parseYaml("a: {<<: *missing}", { merge: true })).toThrow();
	});

	test("a syntax error", () => {
		expect(() => parseYaml("a: [1, 2", { merge: true })).toThrow();
		expect(() => parseYaml("a: 1\n---\nb: 2\n", { merge: true })).toThrow(
			/multiple documents/,
		);
	});

	test("a merge key whose value is not a mapping", () => {
		expect(() => parseYaml("a: &a [1]\nb: {<<: *a}", { merge: true })).toThrow(
			"Merge sources must be maps or map aliases",
		);
	});
});
