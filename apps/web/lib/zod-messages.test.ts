import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import "./zod-messages.ts";

const first = (schema: z.ZodType, value: unknown) =>
	schema.safeParse(value).error?.issues[0]?.message;

test("schema checks without a message read as plain words", () => {
	assert.equal(first(z.string().min(1), ""), "Required");
	assert.equal(first(z.string().min(3), "a"), "At least 3 characters");
	assert.equal(first(z.number().min(1).max(10), 0), "Must be at least 1");
	assert.equal(first(z.number().min(1).max(10), 11), "Must be at most 10");
	assert.equal(first(z.string().email(), "x"), "Enter a valid email address");
	assert.equal(first(z.number(), undefined), "Required");
});

test("a message written in the schema wins", () => {
	assert.equal(
		first(z.string().min(1, "Name is required"), ""),
		"Name is required",
	);
});
