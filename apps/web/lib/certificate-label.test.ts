import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CUSTOM_RESOLVER_OPTION,
	httpsCertificateLabel,
	RESOLVER_NAME_LABEL,
	RESOLVER_NAME_PLACEHOLDER,
} from "./certificate-label.ts";

test("the custom certificate option is named Custom Resolver", () => {
	assert.equal(CUSTOM_RESOLVER_OPTION, "Custom Resolver");
	assert.equal(httpsCertificateLabel("custom"), "Custom Resolver");
	assert.equal(httpsCertificateLabel("letsencrypt"), "Let's Encrypt");
	assert.equal(httpsCertificateLabel(undefined), "On");
});

test("the resolver field is not named after Let's Encrypt", () => {
	assert.equal(RESOLVER_NAME_LABEL, "Resolver name");
	assert.equal(RESOLVER_NAME_PLACEHOLDER, "cloudflare");
});
