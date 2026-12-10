import { expect, test } from "vitest";
import { keyValues, splitSections } from "./shell";

test("sections: markers, blank lines, text before the first marker, repeats", () => {
	const output = [
		"preamble noise",
		"<<one",
		"a=1",
		"",
		"   ",
		"b",
		"<<two",
		"<<one",
		"c=x=y",
		"<<not a marker",
		"<<three",
	].join("\n");
	const sections = splitSections(output);
	expect(sections).toEqual({
		one: ["c=x=y", "<<not a marker"],
		two: [],
		three: [],
	});
	expect(keyValues(["a=1", "b", "c=x=y", "=v"])).toEqual({
		a: "1",
		b: "",
		c: "x=y",
		"": "v",
	});
	expect(keyValues(undefined)).toEqual({});
});
