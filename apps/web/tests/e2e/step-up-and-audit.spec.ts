import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	addVirtualAuthenticator,
	ageSessions,
	createAccount,
	createOrganization,
	expectHome,
	fillSignUp,
	freshTotp,
	inviteTo,
	PASSWORD,
	signIn,
	signOut,
	uniqueEmail,
	waitForEmail,
} from "./helpers";

// An account that is an admin of an organization of its own, so turning
// the setting on doesn't touch the shared test organization.
async function adminOfNewOrganization(page: Page, prefix: string) {
	const organization = await createOrganization(`E2E ${prefix} ${Date.now()}`);
	const email = uniqueEmail(prefix);
	const invitationId = await inviteTo(organization.id, email, "admin");
	await page.goto(await waitForEmail(email, "invite"));
	await expect(page).toHaveURL(new RegExp(`invitation\\?id=${invitationId}`));
	await fillSignUp(
		page,
		{ name: `E2E ${prefix}`, email },
		{ verified: true, submit: "Create account and join" },
	);
	await page.getByRole("button", { name: "Accept invitation" }).click();
	await page.getByRole("link", { name: "Continue to Panara Cloud" }).click();
	await expectHome(page);
	return { email, organization };
}

const stepUpDialog = (page: Page) => page.getByTestId("step-up-dialog");

async function confirmWithPassword(page: Page, password = PASSWORD) {
	const dialog = stepUpDialog(page);
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText("Confirm it's you");
	await dialog.getByLabel("Password").fill(password);
	await dialog.getByRole("button", { name: "Confirm" }).click();
}

const settingSwitch = (page: Page) =>
	page.getByRole("switch", { name: "Confirm identity for dangerous actions" });

async function createApiKey(page: Page, name: string) {
	await page.goto("/settings/api-keys/new");
	await page.getByLabel("Name").fill(name);
	await page.getByRole("button", { name: "Create key" }).click();
}

async function deleteApiKey(page: Page, name: string) {
	await page.goto("/settings/api-keys");
	await page.getByRole("button", { name: `Actions for ${name}` }).click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Delete" })
		.click();
}

const auditRows = (page: Page) => page.getByTestId("audit-row");

test("confirm identity: the setting, a refused action retried after the password, a passkey, and the audit log", async ({
	context,
	page,
}) => {
	await addVirtualAuthenticator(context, page);
	const { email } = await adminOfNewOrganization(page, "stepup");

	// A passkey to confirm with later (adding one needs a fresh sign-in).
	await page.goto("/account/security");
	await page.getByRole("button", { name: "Add a passkey" }).click();
	const passkeyDialog = page.getByRole("dialog");
	await passkeyDialog.getByLabel("Passkey name").fill("Laptop");
	await passkeyDialog.getByRole("button", { name: "Create passkey" }).click();
	await expect(passkeyDialog).toBeHidden();

	// A sign-in older than 5 minutes: turning it on asks to confirm first,
	// and a wrong password is refused.
	ageSessions(email);
	await page.goto("/settings/security");
	await expect(settingSwitch(page)).not.toBeChecked();
	await settingSwitch(page).click();
	const dialog = stepUpDialog(page);
	await expect(dialog).toBeVisible();
	await dialog.getByLabel("Password").fill("not my password at all");
	await dialog.getByRole("button", { name: "Confirm" }).click();
	await expect(dialog.getByRole("alert")).toContainText(
		"The password is incorrect.",
	);
	await dialog.getByLabel("Password").fill(PASSWORD);
	await dialog.getByRole("button", { name: "Confirm" }).click();
	await expect(dialog).toBeHidden();
	await expect(settingSwitch(page)).toBeChecked();

	// A sign-in from the last 5 minutes counts: no question.
	await signOut(page);
	await signIn(page, email);
	await expectHome(page);
	await createApiKey(page, "fresh");
	await expect(
		page
			.getByRole("dialog")
			.getByRole("heading", { name: "Copy your new key" }),
	).toBeVisible();
	await expect(stepUpDialog(page)).toBeHidden();
	await page.getByRole("button", { name: "I've saved it" }).click();

	// Once it is older, creating a key asks. Cancelling creates nothing.
	ageSessions(email);
	await createApiKey(page, "first");
	await expect(stepUpDialog(page)).toBeVisible();
	await stepUpDialog(page).getByRole("button", { name: "Cancel" }).click();
	await expect(stepUpDialog(page)).toBeHidden();
	await expect(page.getByText(/Confirm it's you to continue/)).toBeVisible();
	await page.goto("/settings/api-keys");
	await expect(
		page.getByRole("cell", { name: "fresh", exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole("cell", { name: "first", exact: true }),
	).toHaveCount(0);

	// Confirming runs the same request again.
	await createApiKey(page, "ci");
	await confirmWithPassword(page);
	await expect(
		page
			.getByRole("dialog")
			.getByRole("heading", { name: "Copy your new key" }),
	).toBeVisible();
	await page.getByRole("button", { name: "I've saved it" }).click();
	await expect(
		page.getByRole("cell", { name: "ci", exact: true }),
	).toBeVisible();

	// Another session confirms with the passkey and stays signed in as it is.
	await signOut(page);
	await signIn(page, email);
	await expectHome(page);
	ageSessions(email);
	await deleteApiKey(page, "ci");
	await expect(stepUpDialog(page)).toBeVisible();
	await stepUpDialog(page).getByRole("tab", { name: "Passkey" }).click();
	await stepUpDialog(page).getByRole("button", { name: "Use passkey" }).click();
	await expect(stepUpDialog(page)).toBeHidden();
	await expect(page.getByText("API key deleted")).toBeVisible();
	await page.reload();
	await expect(page.getByRole("cell", { name: "ci", exact: true })).toHaveCount(
		0,
	);
	await expect(
		page.getByRole("cell", { name: "fresh", exact: true }),
	).toBeVisible();

	// The audit log tells it as it happened.
	await page.goto("/settings/audit-log");
	await expect(
		page.getByRole("heading", { name: "Audit log", level: 1 }),
	).toBeVisible();
	const name = "E2E stepup";
	for (const [sentence, count] of [
		[`${name} revoked API key ci`, 1],
		[`${name} confirmed their identity with a passkey`, 1],
		[`${name} created API key ci`, 1],
		// Turning the setting on, then creating the key.
		[`${name} confirmed their identity with their password`, 2],
		[`${name} turned on "Confirm identity for dangerous actions"`, 1],
		[`${name} failed to confirm their identity with their password`, 1],
	] as const) {
		await expect(auditRows(page).filter({ hasText: sentence })).toHaveCount(
			count,
		);
	}
	// The address the proxy saw, and the browser.
	await expect(
		auditRows(page).filter({
			hasText: "confirmed their identity with a passkey",
		}),
	).toContainText(/Chrome\//);
	await expect(
		auditRows(page).filter({ hasText: "Failed" }).first(),
	).toContainText("failed to confirm");

	// Filtered by action, then exported as it is filtered.
	await page.getByRole("combobox", { name: "Action" }).click();
	await page.getByRole("option", { name: "API key revoked" }).click();
	await expect(auditRows(page)).toHaveCount(1);
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export CSV" }).click();
	const file = await (await download).path();
	const csv = readFileSync(file, "utf8").trim().split("\r\n");
	expect(csv[0]).toMatch(/^Time \(UTC\),Event,Action,Outcome,Actor/);
	expect(csv).toHaveLength(2);
	expect(csv[1]).toContain(`${name} revoked API key ci`);
	expect(csv[1]).toContain("api_key.revoke");

	// Turning it off is confirmed twice: the dialog, then (this session
	// confirmed recently) nothing more.
	await page.goto("/settings/security");
	await settingSwitch(page).click();
	const off = page.getByRole("alertdialog");
	await expect(off).toContainText("Stop confirming identity?");
	await off.getByRole("button", { name: "Turn off" }).click();
	await expect(settingSwitch(page)).not.toBeChecked();

	// Each user sees their own sign-ins on their account page.
	await page.goto("/account/security");
	const activity = page.getByRole("heading", { name: "Recent activity" });
	await activity.scrollIntoViewIfNeeded();
	await expect(
		auditRows(page)
			.filter({ hasText: `${name} signed in` })
			.first(),
	).toBeVisible();
});

test("confirm identity with an authenticator code", async ({ page }) => {
	const { email } = await adminOfNewOrganization(page, "steptotp");
	await page.goto("/account/security");
	await page.getByRole("button", { name: "Turn on", exact: true }).click();
	const setup = page.getByRole("dialog");
	await setup.getByLabel("Password").fill(PASSWORD);
	await setup.getByRole("button", { name: "Continue" }).click();
	const secret = (
		(await setup.getByTestId("totp-secret").textContent()) ?? ""
	).replace(/\s+/g, "");
	await setup
		.getByLabel("6-digit code from the app")
		.fill(await freshTotp(secret));
	await setup.getByRole("button", { name: "Verify and turn on" }).click();
	await setup.getByRole("button", { name: "I've saved my codes" }).click();
	await expect(setup).toBeHidden();

	ageSessions(email);
	await page.goto("/settings/security");
	await settingSwitch(page).click();
	const dialog = stepUpDialog(page);
	await expect(dialog).toBeVisible();
	await dialog.getByRole("tab", { name: "Authenticator code" }).click();
	await dialog.getByLabel("Code from your authenticator app").fill("000000");
	await dialog.getByRole("button", { name: "Confirm" }).click();
	await expect(dialog.getByRole("alert")).toContainText("incorrect");
	await dialog.getByLabel("Code from your authenticator app").clear();
	await dialog
		.getByLabel("Code from your authenticator app")
		.fill(await freshTotp(secret));
	await dialog.getByRole("button", { name: "Confirm" }).click();
	await expect(dialog).toBeHidden();
	await expect(settingSwitch(page)).toBeChecked();
});

test("changing the email on an old session asks to confirm instead of signing in again", async ({
	page,
}) => {
	const account = await createAccount(page, "stalemail");
	ageSessions(account.email);
	await page.goto("/account/profile");
	await page.getByRole("button", { name: "Change email" }).click();
	const form = page.getByRole("dialog", { name: "Change email" });
	const next = uniqueEmail("moved");
	await form.getByLabel("New email address").fill(next);
	await form.getByRole("button", { name: "Send confirmation" }).click();
	const dialog = stepUpDialog(page);
	await expect(dialog).toContainText("This change needs a recent sign-in");
	await dialog.getByLabel("Password").fill(PASSWORD);
	await dialog.getByRole("button", { name: "Confirm" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText("We sent a confirmation link to")).toBeVisible();
});

test("members see neither the audit log nor the security settings", async ({
	page,
}) => {
	await createAccount(page, "auditmember");
	await page.goto("/settings");
	await expect(page.getByRole("link", { name: /Audit log/ })).toHaveCount(0);
	for (const section of ["/settings/audit-log", "/settings/security"]) {
		await page.goto(section);
		await expect(page).not.toHaveURL(new RegExp(`${section}$`));
	}
});

const memberRow = (page: Page, email: string) =>
	page.getByRole("table").first().getByRole("row").filter({ hasText: email });

async function rowAction(page: Page, email: string, action: string) {
	await memberRow(page, email)
		.getByRole("button", { name: "Open menu" })
		.click();
	await page.getByRole("menuitem", { name: action }).click();
}

test("changing a role and removing a member go through the sign-in system and ask too", async ({
	page,
}) => {
	const { email } = await adminOfNewOrganization(page, "steprole");
	ageSessions(email);
	await page.goto("/settings/security");
	await settingSwitch(page).click();
	await confirmWithPassword(page);
	await expect(settingSwitch(page)).toBeChecked();

	const member = uniqueEmail("steprole-member");
	const removed = uniqueEmail("steprole-removed");
	await page.goto("/settings/members");
	for (const address of [member, removed]) {
		await page.getByRole("button", { name: "Invite member" }).click();
		const invite = page.getByRole("dialog", { name: "Invite member" });
		await invite.getByLabel("Email").fill(address);
		await invite.getByRole("radio", { name: /Initial password/ }).click();
		await invite.getByLabel("Password", { exact: true }).fill(PASSWORD);
		await invite.getByLabel("Confirm", { exact: true }).fill(PASSWORD);
		await invite.getByRole("button", { name: "Create member" }).click();
		await expect(invite).toBeHidden();
		await expect(memberRow(page, address)).toBeVisible();
	}

	await signOut(page);
	await signIn(page, email);
	await expectHome(page);
	ageSessions(email);
	await page.goto("/settings/members");
	await rowAction(page, member, "Change role");
	const change = page.getByRole("dialog", { name: "Change role" });
	await change.getByRole("combobox").click();
	await page.getByRole("option", { name: "Admin" }).click();
	await change.getByRole("button", { name: "Save" }).click();
	await confirmWithPassword(page);
	await expect(stepUpDialog(page)).toBeHidden();
	await expect(change).toBeHidden();
	await expect(memberRow(page, member)).toContainText(/admin/i);

	await signOut(page);
	await signIn(page, email);
	await expectHome(page);
	ageSessions(email);
	await page.goto("/settings/members");
	await rowAction(page, removed, "Delete user");
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Delete user" })
		.click();
	await confirmWithPassword(page);
	await expect(page.getByText("User deleted successfully")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(memberRow(page, removed)).toHaveCount(0);

	await page.goto("/settings/audit-log");
	await expect(
		auditRows(page).filter({
			hasText: `E2E steprole changed the role of ${member} to admin`,
		}),
	).toHaveCount(1);
	await expect(
		auditRows(page).filter({ hasText: `E2E steprole removed ${removed}` }),
	).toHaveCount(1);
	await expect(
		auditRows(page).filter({
			hasText: `E2E steprole created an account for ${member}`,
		}),
	).toHaveCount(1);
});
