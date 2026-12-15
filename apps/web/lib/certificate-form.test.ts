import assert from "node:assert/strict";
import { test } from "node:test";
import {
	certificateDefaults,
	certificateFields,
	certificateSchema,
	certificateValues,
} from "./certificate-form.ts";

const issues = (creating: boolean, values: object) => {
	const result = certificateSchema(creating).safeParse({
		...certificateDefaults(),
		...values,
	});
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

test("creating asks for the name, the certificate and its key", () => {
	assert.deepEqual(issues(true, {}), {
		name: "Enter a name for the certificate",
		certificateData:
			"Paste the certificate, from its BEGIN line to its END line",
		privateKey: "Paste the private key that goes with it",
	});
});

test("editing keeps the saved private key when it is left empty", () => {
	assert.deepEqual(
		issues(false, { name: "Wildcard", certificateData: "PEM" }),
		{},
	);
	assert.deepEqual(
		certificateValues({ name: "Wildcard", certificateData: "PEM" }),
		{ name: "Wildcard", certificateData: "PEM", privateKey: "", serverId: "" },
	);
});

test("the Panara Cloud host is sent as no server", () => {
	const base = { name: "W", certificateData: "C", privateKey: "K" };
	assert.equal(
		certificateFields({ ...base, serverId: "" }).serverId,
		undefined,
	);
	assert.equal(
		certificateFields({ ...base, serverId: "local" }).serverId,
		undefined,
	);
	assert.equal(certificateFields({ ...base, serverId: "s1" }).serverId, "s1");
});
