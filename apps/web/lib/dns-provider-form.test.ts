import assert from "node:assert/strict";
import { test } from "node:test";
import {
	dnsProviderConfig,
	dnsProviderDefaults,
	dnsProviderSchema,
	dnsProviderValues,
} from "./dns-provider-form.ts";
import { SAVED_SECRET } from "./saved-secret.ts";

const issues = (creating: boolean, values: object) => {
	const result = dnsProviderSchema(creating).safeParse({
		...dnsProviderDefaults(),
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

test("creating asks for a name and the chosen provider's credentials", () => {
	assert.deepEqual(issues(true, {}), {
		name: "Enter a name for the provider",
		apiToken: "Enter the API token",
	});
	assert.deepEqual(issues(true, { name: "dns", providerType: "ovh" }), {
		applicationKey: "Enter the application key",
		applicationSecret: "Enter the application secret",
		consumerKey: "Enter the consumer key",
	});
	assert.deepEqual(issues(true, { name: "prod dns", apiToken: "t" }), {
		name: "Use only letters, numbers, dashes and underscores",
	});
});

test("editing keeps saved secrets when they are left empty", () => {
	assert.deepEqual(issues(false, { name: "dns", providerType: "route53" }), {});
	const values = dnsProviderValues({
		name: "aws",
		providerType: "route53",
		config: { accessKeyId: SAVED_SECRET, secretAccessKey: SAVED_SECRET },
	});
	assert.equal(values.accessKeyId, "");
	assert.deepEqual(dnsProviderConfig(values, true), {
		providerType: "route53",
		config: { accessKeyId: SAVED_SECRET, secretAccessKey: SAVED_SECRET },
	});
});

test("only the chosen provider's fields are sent, the zone when set", () => {
	const values = {
		...dnsProviderDefaults(),
		name: "ovh",
		providerType: "ovh" as const,
		apiToken: "left over",
		applicationKey: "ak",
		applicationSecret: "as",
		consumerKey: "ck",
		zone: " example.com ",
	};
	assert.deepEqual(dnsProviderConfig(values, false), {
		providerType: "ovh",
		config: {
			endpoint: "ovh-eu",
			applicationKey: "ak",
			applicationSecret: "as",
			consumerKey: "ck",
			zone: "example.com",
		},
	});
	assert.equal(
		"zone" in dnsProviderConfig({ ...values, zone: "" }, false).config,
		false,
	);
});

test("a stored OVH provider fills its public fields", () => {
	const values = dnsProviderValues({
		name: "ovh",
		providerType: "ovh",
		config: {
			endpoint: "ovh-ca",
			applicationKey: "ak",
			applicationSecret: SAVED_SECRET,
			consumerKey: SAVED_SECRET,
		},
	});
	assert.equal(values.endpoint, "ovh-ca");
	assert.equal(values.applicationKey, "ak");
	assert.equal(values.consumerKey, "");
	assert.equal(values.zone, "");
});
