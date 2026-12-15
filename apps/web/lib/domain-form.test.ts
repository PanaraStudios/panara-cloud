import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addMiddleware,
	domainDefaults,
	domainFields,
	domainSchema,
	domainValues,
	hasAdvancedRouting,
} from "./domain-form.ts";

const issues = (values: object) => {
	const result = domainSchema.safeParse(values);
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues.map((issue) => [
					issue.path.join("."),
					issue.message,
				]),
			);
};

const app = { ...domainDefaults("application"), host: "app.example.com" };

test("the host is required, trimmed and checked", () => {
	assert.ok(issues(domainDefaults("application")).host);
	assert.ok(issues({ ...app, host: " app.example.com" }).host);
	assert.ok(issues({ ...app, host: "under_score.example.com" }).host);
	assert.deepEqual(issues(app), {});
});

test("the port is empty or 1 to 65535", () => {
	assert.deepEqual(issues({ ...app, port: "" }), {});
	assert.deepEqual(issues({ ...app, port: "8080" }), {});
	assert.ok(issues({ ...app, port: "0" }).port);
	assert.ok(issues({ ...app, port: "65536" }).port);
	assert.ok(issues({ ...app, port: "80a" }).port);
});

test("HTTPS needs a certificate source; a custom one needs its resolver", () => {
	assert.ok(
		issues({ ...app, https: true, certificateType: "" }).certificateType,
	);
	assert.deepEqual(
		issues({ ...app, https: true, certificateType: "letsencrypt" }),
		{},
	);
	assert.ok(
		issues({ ...app, https: true, certificateType: "custom" })
			.customCertResolver,
	);
});

test("compose domains name their service", () => {
	assert.ok(issues({ ...app, domainType: "compose" }).serviceName);
	assert.deepEqual(
		issues({ ...app, domainType: "compose", serviceName: "web" }),
		{},
	);
});

test("strip path, internal path and entrypoint rules", () => {
	assert.ok(issues({ ...app, stripPath: true }).stripPath);
	assert.ok(issues({ ...app, stripPath: true, path: "/" }).stripPath);
	assert.deepEqual(issues({ ...app, stripPath: true, path: "/api" }), {});
	assert.ok(issues({ ...app, internalPath: "api" }).internalPath);
	assert.deepEqual(issues({ ...app, internalPath: "/api" }), {});
	assert.ok(issues({ ...app, useCustomEntrypoint: true }).customEntrypoint);
});

test("fields leave empty values to the backend's defaults", () => {
	assert.deepEqual(domainFields({ ...app, host: "app.example.com" }), {
		host: "app.example.com",
		path: undefined,
		port: undefined,
		https: true,
		certificateType: "letsencrypt",
		customCertResolver: undefined,
		customEntrypoint: undefined,
		internalPath: undefined,
		stripPath: false,
		serviceName: undefined,
		middlewares: [],
	});
	assert.equal(
		domainFields({ ...app, https: false, certificateType: "" }).certificateType,
		"none",
	);
	const full = domainFields({
		...app,
		port: "8080",
		https: true,
		certificateType: "custom",
		customCertResolver: "cf",
		useCustomEntrypoint: false,
		customEntrypoint: "web-alt",
		path: "/api",
		middlewares: ["a@file"],
	});
	assert.equal(full.port, 8080);
	assert.equal(full.certificateType, "custom");
	assert.equal(full.customEntrypoint, undefined, "switched off, so not sent");
	assert.equal(full.path, "/api");
});

test("a stored domain becomes values; advanced opens when it holds something", () => {
	const values = domainValues(
		{
			host: "shop.example.com",
			https: true,
			certificateType: "letsencrypt",
			port: 3000,
			path: "/",
			middlewares: null,
		},
		"application",
	);
	assert.equal(values.port, "3000");
	assert.equal(values.useCustomEntrypoint, false);
	assert.equal(hasAdvancedRouting(values), false);
	assert.equal(
		hasAdvancedRouting({ ...values, middlewares: ["x@file"] }),
		true,
	);
	assert.equal(hasAdvancedRouting({ ...values, path: "/api" }), true);
	assert.equal(
		hasAdvancedRouting({
			...values,
			customEntrypoint: "x",
			useCustomEntrypoint: true,
		}),
		true,
	);
});

test("middlewares: trimmed, no duplicates, nothing for empty input", () => {
	assert.deepEqual(addMiddleware([], " a@file "), ["a@file"]);
	assert.equal(addMiddleware(["a@file"], "a@file"), null);
	assert.equal(addMiddleware([], "  "), null);
});
