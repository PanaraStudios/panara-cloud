import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type PanelDomainValues,
	panelDomainInput,
	panelDomainSchema,
	panelDomainValues,
} from "./panel-domain-form.ts";

const base: PanelDomainValues = panelDomainValues({}, false);
const parse = (values: Partial<PanelDomainValues>) =>
	panelDomainSchema.safeParse({ ...base, ...values });

test("an empty domain is allowed and clears it", () => {
	const result = parse({});
	assert.ok(result.success);
	assert.equal(panelDomainInput(result.data).host, undefined);
});

test("a domain is trimmed, lowercased and checked", () => {
	const ok = parse({ domain: "  Panel.Example.com " });
	assert.ok(ok.success);
	assert.equal(ok.data.domain, "panel.example.com");
	assert.equal(parse({ domain: "bad_domain" }).success, false);
});

test("Let's Encrypt needs an email only when it is used", () => {
	const result = parse({
		domain: "panel.example.com",
		https: true,
		certificateType: "letsencrypt",
	});
	assert.equal(result.success, false);
	assert.deepEqual(result.error?.issues[0]?.path, ["letsEncryptEmail"]);
	assert.ok(parse({ domain: "panel.example.com", https: true }).success);
});

test("setup suggests HTTPS through Let's Encrypt until a domain is saved", () => {
	assert.deepEqual(panelDomainValues({}, true), {
		domain: "",
		certificateType: "letsencrypt",
		letsEncryptEmail: "",
		https: true,
	});
	assert.equal(
		panelDomainValues({ host: "a.example.com", https: false }, true).https,
		false,
	);
});
