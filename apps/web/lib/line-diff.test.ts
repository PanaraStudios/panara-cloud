import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	changedLineCount,
	type DiffLine,
	diffLines,
	foldUnchanged,
} from "./line-diff.ts";

const signs = (lines: DiffLine[]) =>
	lines.map(
		(line) =>
			`${line.kind === "same" ? " " : line.kind === "added" ? "+" : "-"}${line.text}`,
	);

// Applying a diff to its old text gives the new one.
const apply = (lines: DiffLine[]) =>
	lines.filter((line) => line.kind !== "removed").map((line) => line.text);
const revert = (lines: DiffLine[]) =>
	lines.filter((line) => line.kind !== "added").map((line) => line.text);

describe("diffLines", () => {
	test("equal texts have no changes", () => {
		const lines = diffLines("a\nb\n", "a\nb\n");
		assert.deepEqual(signs(lines), [" a", " b"]);
		assert.equal(changedLineCount(lines), 0);
	});

	test("a changed line is removed, then added, with both line numbers", () => {
		const before = "services:\n  web:\n    image: nginx:alpine\n";
		const after = "services:\n  web:\n    image: nginx:1.27\n";
		const lines = diffLines(before, after);
		assert.deepEqual(signs(lines), [
			" services:",
			"   web:",
			"-    image: nginx:alpine",
			"+    image: nginx:1.27",
		]);
		assert.deepEqual(lines[2], {
			kind: "removed",
			text: "    image: nginx:alpine",
			oldNo: 3,
		});
		assert.deepEqual(lines[3], {
			kind: "added",
			text: "    image: nginx:1.27",
			newNo: 3,
		});
		assert.equal(changedLineCount(lines), 2);
	});

	test("added and removed lines keep the numbers of their own side", () => {
		const lines = diffLines("a\nb\nc\n", "a\nx\nc\nd\n");
		assert.deepEqual(signs(lines), [" a", "-b", "+x", " c", "+d"]);
		assert.deepEqual(
			lines.map((line) => [
				"oldNo" in line ? line.oldNo : null,
				"newNo" in line ? line.newNo : null,
			]),
			[
				[1, 1],
				[2, null],
				[null, 2],
				[3, 3],
				[null, 4],
			],
		);
	});

	test("an empty side is all added or all removed", () => {
		assert.deepEqual(signs(diffLines("", "a\nb")), ["+a", "+b"]);
		assert.deepEqual(signs(diffLines("a\nb\n", "")), ["-a", "-b"]);
		assert.deepEqual(diffLines("", ""), []);
	});

	test("a missing final newline and CRLF line ends are not changes", () => {
		assert.equal(changedLineCount(diffLines("a\nb", "a\r\nb\r\n")), 0);
	});

	test("the edit script is minimal and reproduces both texts", () => {
		const cases: [string, string][] = [
			["a\nb\nc\nd\ne\n", "a\nc\nd\nb\ne\n"],
			["x\ny\nz\n", "z\ny\nx\n"],
			["1\n2\n3\n4\n5\n6\n", "0\n1\n2\n4\n5\n7\n6\n"],
			["same\nsame\nsame\n", "same\nother\nsame\nsame\n"],
		];
		for (const [before, after] of cases) {
			const lines = diffLines(before, after);
			assert.deepEqual(apply(lines), after.trimEnd().split("\n"));
			assert.deepEqual(revert(lines), before.trimEnd().split("\n"));
		}
		// Moving one line is one removal and one addition.
		assert.equal(
			changedLineCount(diffLines("a\nb\nc\nd\ne\n", "a\nc\nd\nb\ne\n")),
			2,
		);
	});

	test("random edits always reproduce both texts", () => {
		let seed = 7;
		const random = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		for (let round = 0; round < 200; round++) {
			const before = Array.from({ length: Math.floor(random() * 12) }, () =>
				String(Math.floor(random() * 4)),
			);
			const after = before.flatMap((line) => {
				const roll = random();
				if (roll < 0.2) return [];
				if (roll < 0.4) return [line, String(Math.floor(random() * 4))];
				if (roll < 0.5) return [String(Math.floor(random() * 4))];
				return [line];
			});
			const lines = diffLines(before.join("\n"), after.join("\n"));
			assert.deepEqual(apply(lines), after);
			assert.deepEqual(revert(lines), before);
		}
	});
});

describe("foldUnchanged", () => {
	const file = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);

	test("folds long unchanged stretches and keeps context around changes", () => {
		const after = [...file];
		after[14] = "changed";
		const blocks = foldUnchanged(diffLines(file.join("\n"), after.join("\n")));
		assert.deepEqual(
			blocks.map((block) =>
				block.type === "folded"
					? `fold ${block.lines.length}`
					: `show ${block.lines.length}`,
			),
			["fold 11", "show 8", "fold 12"],
		);
		const shown = blocks[1];
		assert.ok(shown?.type === "lines");
		assert.deepEqual(signs(shown.lines).slice(1, 5), [
			" line 13",
			" line 14",
			"-line 15",
			"+changed",
		]);
		// Every line is in exactly one block.
		assert.equal(
			blocks.reduce((sum, block) => sum + block.lines.length, 0),
			31,
		);
	});

	test("short unchanged stretches stay visible", () => {
		const after = [...file.slice(0, 10)];
		after[2] = "x";
		after[8] = "y";
		const blocks = foldUnchanged(
			diffLines(file.slice(0, 10).join("\n"), after.join("\n")),
		);
		assert.deepEqual(
			blocks.map((block) => block.type),
			["lines"],
		);
	});

	test("folded stretches keep the same id for the same diff", () => {
		const after = [...file];
		after[0] = "first";
		const a = foldUnchanged(diffLines(file.join("\n"), after.join("\n")));
		const b = foldUnchanged(diffLines(file.join("\n"), after.join("\n")));
		assert.deepEqual(
			a.map((block) => (block.type === "folded" ? block.id : null)),
			b.map((block) => (block.type === "folded" ? block.id : null)),
		);
		assert.equal(a.at(-1)?.type, "folded");
	});

	test("an unchanged file is one fold", () => {
		const blocks = foldUnchanged(diffLines(file.join("\n"), file.join("\n")));
		assert.deepEqual(
			blocks.map((block) => block.type),
			["folded"],
		);
	});
});
