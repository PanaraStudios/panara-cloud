import { expect, test } from "vitest";
import { parseEnvLines } from "./sandbox";

test("sandbox env keeps KEY=value lines only", () => {
	expect(parseEnvLines(null)).toEqual([]);
	expect(parseEnvLines("")).toEqual([]);
	expect(
		parseEnvLines(
			"  A=1  \n#B=2\n  # C=3\n\nNOVALUE\n=x\nD= spaced value \r\nE==",
		),
	).toEqual(["A=1", "=x", "D= spaced value", "E=="]);
});
