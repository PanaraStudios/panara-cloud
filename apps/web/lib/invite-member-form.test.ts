import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BUILT_IN_PROVIDER,
	type InviteMemberValues,
	invitationProvider,
	inviteMemberDefaults,
	inviteMemberSchema,
} from "./invite-member-form.ts";

const issues = (values: Partial<InviteMemberValues>) => {
	const result = inviteMemberSchema.safeParse({
		...inviteMemberDefaults,
		...values,
	});
	return result.success
		? {}
		: Object.fromEntries(
				result.error.issues
					.toReversed()
					.map((issue) => [issue.path.join("."), issue.message]),
			);
};

test("an invitation needs only an email address", () => {
	assert.equal(issues({}).email, "Enter their email address");
	assert.equal(
		issues({ email: "nope" }).email,
		"Enter an email address, such as name@example.com",
	);
	assert.deepEqual(issues({ email: "a@example.test" }), {});
});

test("an initial password is long enough and typed twice", () => {
	const base = { email: "a@example.test", mode: "credentials" as const };
	assert.deepEqual(issues(base), {
		password: "Enter a password for them",
		confirmPassword: "Type the password again",
	});
	assert.equal(
		issues({ ...base, password: "short", confirmPassword: "short" }).password,
		"Use at least 12 characters",
	);
	assert.equal(
		issues({
			...base,
			password: "a long password",
			confirmPassword: "another password",
		}).confirmPassword,
		"The two passwords don't match",
	);
	assert.deepEqual(
		issues({
			...base,
			password: "a long password",
			confirmPassword: "a long password",
		}),
		{},
	);
});

test("the built-in sender is sent as no provider", () => {
	const providers = [{ _id: "n1" }];
	assert.equal(invitationProvider(BUILT_IN_PROVIDER, providers), undefined);
	assert.equal(invitationProvider("n1", providers), "n1");
	assert.equal(invitationProvider("n1", undefined), undefined);
});
