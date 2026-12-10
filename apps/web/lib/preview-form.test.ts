import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addPreviewLabel,
	previewDomainFields,
	previewDomainSchema,
	previewDomainValues,
	previewEnvironmentFields,
	previewSettingsFields,
	previewSettingsSchema,
	previewSettingsValues,
} from "./preview-form.ts";

test("preview settings fall back as before", () => {
	const values = previewSettingsValues({ enabled: true }, undefined);
	assert.equal(values.wildcard, "*.sslip.io");
	assert.equal(values.path, "/");
	assert.equal(values.port, "3000");
	assert.equal(values.limit, "3");
	assert.equal(values.certificateType, "none");
	assert.equal(values.requireCollaboratorPermissions, true);
	assert.equal(values.env, "");
});

test("preview settings are sent as numbers", () => {
	const values = {
		...previewSettingsValues({ enabled: true, labels: ["qa"] }, null),
		port: "8080",
		limit: "5",
		env: "A=1",
	};
	assert.deepEqual(previewSettingsFields(values), {
		enabled: true,
		wildcard: "*.sslip.io",
		port: 8080,
		labels: ["qa"],
		limit: 5,
		https: false,
		path: "/",
		certificateType: "none",
		customCertResolver: "",
		requireCollaboratorPermissions: true,
	});
	assert.deepEqual(previewEnvironmentFields(values), {
		previewEnv: "A=1",
		previewBuildArgs: "",
		previewBuildSecrets: "",
	});
});

test("preview settings check the port, the limit and a custom resolver", () => {
	const base = previewSettingsValues({ enabled: true }, null);
	const result = previewSettingsSchema.safeParse({
		...base,
		port: "0",
		limit: "",
		certificateType: "custom",
	});
	assert.equal(result.success, false);
	const messages = Object.fromEntries(
		(result.error?.issues ?? []).map((issue) => [issue.path[0], issue.message]),
	);
	assert.deepEqual(messages, {
		port: "Use a port from 1 to 65535",
		limit: "Enter how many previews to keep",
		customCertResolver: "Enter the resolver's name",
	});
	assert.equal(addPreviewLabel(["a"], "  "), null);
	assert.deepEqual(addPreviewLabel(["a"], " b "), ["a", "b"]);
});

test("a preview domain leaves empty path and port out", () => {
	const values = { ...previewDomainValues(null), host: " pr-1.example.com" };
	assert.equal(previewDomainSchema.safeParse(values).success, false);
	assert.deepEqual(
		previewDomainFields({ ...values, host: "pr-1.example.com" }),
		{
			host: "pr-1.example.com",
			path: undefined,
			port: undefined,
			https: false,
			certificateType: "none",
			customCertResolver: undefined,
		},
	);
	const https = previewDomainSchema.safeParse({
		...values,
		host: "pr-1.example.com",
		https: true,
	});
	assert.equal(
		https.error?.issues[0]?.message,
		"Choose where the certificate comes from",
	);
	const saved = previewDomainValues({
		host: "x.example.com",
		https: true,
		port: 3000,
		certificateType: "custom",
		customCertResolver: "myresolver",
	});
	assert.equal(saved.port, "3000");
	assert.equal(previewDomainFields(saved).customCertResolver, "myresolver");
});
