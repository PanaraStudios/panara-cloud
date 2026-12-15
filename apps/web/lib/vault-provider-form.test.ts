import assert from "node:assert/strict";
import { test } from "node:test";
import { SAVED_SECRET } from "./saved-secret.ts";
import {
	assignedProjectsLabel,
	connectionChanged,
	toggleEnvironment,
	toggleProject,
	vaultProviderConfig,
	vaultProviderDefaults,
	vaultProviderSchema,
	vaultProviderValues,
} from "./vault-provider-form.ts";

const issues = (creating: boolean, values: object) => {
	const result = vaultProviderSchema(creating).safeParse({
		...vaultProviderDefaults(),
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

test("creating asks for a name and the chosen provider's fields", () => {
	assert.deepEqual(issues(true, {}), {
		name: "Enter a name for the vault",
		url: "Enter the Vault URL",
		token: "Enter the token",
	});
	assert.deepEqual(issues(true, { name: "a b", providerType: "azure" }), {
		name: "Use only letters, numbers, dashes and underscores",
		vaultUri: "Enter the vault URI",
		tenantId: "Enter the tenant ID",
		azureClientId: "Enter the client ID",
		azureClientSecret: "Enter the client secret",
	});
});

test("editing keeps a saved secret when it is left empty", () => {
	assert.deepEqual(
		issues(false, { name: "v", url: "https://vault.example.com" }),
		{},
	);
});

test("URLs and the parameter path are checked only when given", () => {
	assert.deepEqual(
		issues(true, {
			name: "v",
			providerType: "aws-parameter-store",
			region: "us-east-1",
			accessKeyId: "AKIA",
			secretAccessKey: "s",
			awsEndpoint: "localhost",
			parameterPath: "prod",
		}),
		{
			awsEndpoint: "Enter a full URL, like https://example.com",
			parameterPath: "Start the path with /",
		},
	);
});

test("a personal Doppler token needs the project and config", () => {
	const base = { name: "v", providerType: "doppler" };
	assert.deepEqual(issues(true, { ...base, serviceToken: "dp.st.x" }), {});
	assert.deepEqual(
		Object.keys(issues(true, { ...base, serviceToken: "dp.pt.x" })),
		["dopplerProject", "dopplerConfig"],
	);
	assert.deepEqual(issues(false, { ...base, serviceToken: "" }), {});
});

test("the config holds the provider's fields, with defaults and the mask", () => {
	const values = {
		...vaultProviderDefaults(),
		name: "v",
		url: "https://vault.example.com",
		token: "",
		mount: "",
	};
	assert.deepEqual(vaultProviderConfig(values, true), {
		providerType: "hashicorp",
		config: {
			url: "https://vault.example.com",
			token: SAVED_SECRET,
			mount: "secret",
		},
	});
	assert.deepEqual(
		vaultProviderConfig(
			{
				...vaultProviderDefaults(),
				providerType: "aws-parameter-store",
				region: "eu-west-1",
				accessKeyId: "AKIA",
				secretAccessKey: "s",
				parameterPath: " /prod ",
			},
			false,
		).config,
		{
			region: "eu-west-1",
			accessKeyId: "AKIA",
			secretAccessKey: "s",
			parameterPath: "/prod",
		},
	);
	assert.deepEqual(
		vaultProviderConfig(
			{
				...vaultProviderDefaults(),
				providerType: "scaleway",
				scalewayRegion: "",
				scalewayProjectId: "p",
				scalewaySecretKey: "k",
				scalewayApiUrl: "",
			},
			false,
		).config,
		{
			region: "fr-par",
			projectId: "p",
			secretKey: "k",
			apiUrl: "https://api.scaleway.com",
		},
	);
});

test("a stored vault fills the form, its secrets empty", () => {
	const values = vaultProviderValues({
		name: "azure-prod",
		providerType: "azure",
		config: {
			vaultUri: "https://v.vault.azure.net",
			tenantId: "t",
			clientId: "c",
			clientSecret: SAVED_SECRET,
		},
		assignments: [{ projectId: "p1", environmentIds: ["e1"] }],
	});
	assert.equal(values.vaultUri, "https://v.vault.azure.net");
	assert.equal(values.azureClientId, "c");
	assert.equal(values.azureClientSecret, "");
	assert.deepEqual(values.assignments, [
		{ projectId: "p1", environmentIds: ["e1"] },
	]);
	assert.deepEqual(
		vaultProviderConfig(values, true).config.clientSecret,
		SAVED_SECRET,
	);
});

test("choosing projects and environments", () => {
	const one = toggleProject([], "p1");
	assert.deepEqual(one, [{ projectId: "p1", environmentIds: [] }]);
	const env = toggleEnvironment(one, "p1", "e1");
	assert.deepEqual(env, [{ projectId: "p1", environmentIds: ["e1"] }]);
	assert.deepEqual(toggleEnvironment(env, "p1", "e1"), one);
	assert.deepEqual(toggleProject(env, "p1"), []);
});

test("changing a connection setting asks for the saved secrets again", () => {
	const stored = {
		...vaultProviderDefaults(),
		name: "v",
		url: "https://vault.example.com",
		namespace: "admin",
	};
	const schema = vaultProviderSchema(false, () => stored);
	assert.equal(schema.safeParse(stored).success, true);
	assert.equal(
		schema.safeParse({ ...stored, namespace: "admin " }).success,
		true,
	);
	const moved = schema.safeParse({ ...stored, namespace: "other" });
	assert.equal(moved.success, false);
	assert.deepEqual(
		moved.error?.issues.map((issue) => issue.path.join(".")),
		["token"],
	);
	assert.equal(
		schema.safeParse({ ...stored, namespace: "other", token: "t" }).success,
		true,
	);
	assert.equal(connectionChanged({ ...stored, name: "w" }, stored), false);
});

test("the list never tells a member a vault is unassigned or how many projects it has in all", () => {
	assert.equal(assignedProjectsLabel(0, true), "Not assigned yet");
	assert.equal(assignedProjectsLabel(1, true), "1 project");
	assert.equal(assignedProjectsLabel(3, true), "3 projects");
	assert.equal(assignedProjectsLabel(0, false), "None of your projects");
	assert.equal(assignedProjectsLabel(1, false), "1 of your projects");
	assert.equal(assignedProjectsLabel(3, false), "3 of your projects");
});
