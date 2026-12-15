import assert from "node:assert/strict";
import { test } from "node:test";
import {
	bitbucketCreateFields,
	bitbucketDefaults,
	bitbucketSchema,
	bitbucketTestFields,
	bitbucketUpdateFields,
	giteaCreateFields,
	giteaDefaults,
	giteaSchema,
	giteaUpdateFields,
	giteaValues,
	githubFacts,
	githubSchema,
	githubUpdateFields,
	githubValues,
	gitlabCreateFields,
	gitlabDefaults,
	gitlabSchema,
	gitlabUpdateFields,
	gitlabValues,
} from "./git-provider-form.ts";

const keys = (
	schema: {
		safeParse: (v: unknown) => {
			success: boolean;
			error?: { issues: { path: PropertyKey[] }[] };
		};
	},
	values: object,
) => {
	const result = schema.safeParse(values);
	return result.success
		? []
		: (result.error?.issues ?? []).map((issue) => issue.path.join(".")).sort();
};

test("GitLab: creating needs the application, editing does not", () => {
	assert.deepEqual(keys(gitlabSchema(true), gitlabDefaults()), [
		"applicationId",
		"applicationSecret",
		"name",
	]);
	assert.deepEqual(keys(gitlabSchema(false), gitlabDefaults()), ["name"]);
	const named = { ...gitlabDefaults(), name: "Work" };
	assert.deepEqual(
		keys(gitlabSchema(false), { ...named, gitlabUrl: "gitlab" }),
		["gitlabUrl"],
	);
	assert.deepEqual(
		keys(gitlabSchema(false), { ...named, internalUrl: "not a url" }),
		["internalUrl"],
	);
});

test("GitLab: what create and update receive", () => {
	const values = {
		...gitlabDefaults(),
		name: "Work",
		applicationId: "id",
		applicationSecret: "secret",
	};
	assert.deepEqual(gitlabCreateFields(values), {
		applicationId: "id",
		secret: "secret",
		groupName: "",
		name: "Work",
		gitlabUrl: "https://gitlab.com",
		internalUrl: undefined,
	});
	const stored = gitlabValues({
		name: "Work",
		gitlabUrl: "https://gl.example.test",
	});
	assert.deepEqual(gitlabUpdateFields(stored), {
		groupName: "",
		name: "Work",
		gitlabUrl: "https://gl.example.test",
		internalUrl: "",
	});
});

test("Gitea: an empty secret keeps the saved one when editing", () => {
	const stored = giteaValues({ name: "Home", clientId: "cid" });
	assert.equal(stored.giteaUrl, "https://gitea.com");
	assert.deepEqual(keys(giteaSchema(false), stored), []);
	assert.deepEqual(keys(giteaSchema(true), stored), ["clientSecret"]);
	assert.equal(giteaUpdateFields(stored).clientSecret, undefined);
	assert.equal(giteaUpdateFields(stored).organizationName, "");
	assert.equal(
		giteaCreateFields({ ...giteaDefaults(), organizationName: "" })
			.organizationName,
		undefined,
	);
});

test("Bitbucket: email is required and checked; tokens only creating", () => {
	assert.deepEqual(keys(bitbucketSchema(true), bitbucketDefaults()), [
		"apiToken",
		"email",
		"name",
		"username",
	]);
	const values = {
		...bitbucketDefaults(),
		name: "Team",
		username: "me",
		email: "me@example.test",
	};
	assert.deepEqual(keys(bitbucketSchema(false), values), []);
	assert.deepEqual(keys(bitbucketSchema(false), { ...values, email: "me" }), [
		"email",
	]);
	assert.equal(bitbucketUpdateFields(values).apiToken, undefined);
	assert.equal(
		bitbucketCreateFields({ ...values, apiToken: "t" }).apiToken,
		"t",
	);
	assert.equal(bitbucketTestFields(values).apiToken, "");
});

test("GitHub: the app's page must be on the app's own GitHub", () => {
	const stored = {
		name: "Work GitHub",
		githubUrl: "https://github.com",
		appName: "https://github.com/apps/work-app",
	};
	const values = githubValues(stored);
	assert.deepEqual(values, {
		name: "Work GitHub",
		appName: "https://github.com/apps/work-app",
	});
	const schema = githubSchema(stored.githubUrl);
	assert.deepEqual(keys(schema, values), []);
	assert.deepEqual(keys(schema, { name: " ", appName: "work-app" }), [
		"appName",
		"name",
	]);
	assert.deepEqual(
		keys(schema, { ...values, appName: "https://ghe.example.com/apps/a" }),
		["appName"],
	);
	assert.deepEqual(
		keys(githubSchema("https://ghe.example.com"), {
			...values,
			appName: "https://ghe.example.com/apps/a/",
		}),
		[],
	);
	assert.deepEqual(
		githubUpdateFields({
			name: " Work ",
			appName: " https://github.com/apps/a ",
		}),
		{ name: "Work", appName: "https://github.com/apps/a" },
	);
});

test("GitHub: the facts say whether the app is installed", () => {
	const base = { name: "n", githubUrl: "https://github.com" };
	const installed = githubFacts({
		...base,
		appId: 12,
		installationId: "34",
	});
	assert.deepEqual(
		installed.map((fact) => fact.value),
		["https://github.com", "12", "Installed (ID 34)"],
	);
	assert.equal(githubFacts(base)[2]?.value, "Not installed yet");
	assert.equal(githubFacts(base)[1]?.value, "Unknown");
});
