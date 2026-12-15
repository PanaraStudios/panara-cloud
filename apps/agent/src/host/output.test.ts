import { describe, expect, test } from "vitest";
import { LineSplitter, MAX_LINE_CHARS } from "./output";

const collect = (limit?: number) => {
	const lines: string[] = [];
	let dropped = 0;
	const splitter = new LineSplitter(
		(line) => lines.push(line),
		() => {
			dropped++;
		},
		limit,
	);
	return { lines, splitter, dropped: () => dropped };
};

describe("LineSplitter", () => {
	test("gives whole lines however the stream is cut into chunks", () => {
		const text = '{"a":1}\n\n{"b":2}\r\nlast';
		for (const size of [1, 2, 3, 7, 100]) {
			const { lines, splitter } = collect();
			for (let at = 0; at < text.length; at += size) {
				splitter.push(text.slice(at, at + size));
			}
			expect(lines).toEqual(['{"a":1}', "", '{"b":2}\r']);
			expect(splitter.rest()).toBe("last");
		}
	});

	test("a line at the limit is kept, one character more is dropped and reported once", () => {
		const { lines, splitter, dropped } = collect(8);
		splitter.push("12345678\n123456789\nafter\n1234");
		splitter.push("56789");
		expect(splitter.rest()).toBe("");
		splitter.push("still dropped\nnext\ntail");
		expect(lines).toEqual(["12345678", "after", "next"]);
		expect(dropped()).toBe(1);
		expect(splitter.rest()).toBe("tail");
	});

	// Before the limit the pending line was kept whole and copied on every
	// chunk, about half a millisecond per MiB pending: the single characters
	// below took about 17 s.
	test("a stream that never sends a newline costs no more per chunk as it goes on", () => {
		const { lines, splitter, dropped } = collect();
		const chunk = "x".repeat(32 * 1024);
		const started = performance.now();
		for (let i = 0; i < 200; i++) splitter.push(chunk);
		for (let i = 0; i < 5000; i++) splitter.push("x");
		expect(performance.now() - started).toBeLessThan(2000);
		expect(dropped()).toBe(1);
		expect(splitter.rest()).toBe("");
		splitter.push('\n{"ok":true}\n');
		expect(lines).toEqual(['{"ok":true}']);
	});

	test("single characters up to the limit still make one line", () => {
		const { lines, splitter, dropped } = collect();
		const started = performance.now();
		for (let i = 0; i < MAX_LINE_CHARS; i++) splitter.push("y");
		splitter.push("\n");
		expect(performance.now() - started).toBeLessThan(2000);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toHaveLength(MAX_LINE_CHARS);
		expect(dropped()).toBe(0);
	});
});
