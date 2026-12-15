import { expect, type Page, test } from "@playwright/test";
import { ageSessions, alert, createAccount } from "./helpers";

function sessionRows(page: Page) {
	return page.getByRole("table").locator("tbody").getByRole("row");
}

test("an old session confirms instead of signing in again; the sessions list never asks", async ({
	page,
}) => {
	const account = await createAccount(page, "stale");
	ageSessions(account.email);

	// Listing sessions never needs a fresh sign-in.
	await page.goto("/account/sessions");
	await expect(sessionRows(page).first()).toContainText("This device");
	await expect(sessionRows(page)).toHaveCount(1);
	await expect(alert(page)).toHaveCount(0);

	// Adding a way to sign in asks to confirm (passkeys.spec.ts finishes it).
	await page.goto("/account/security");
	await page.getByRole("button", { name: "Add a passkey" }).click();
	await page
		.getByRole("dialog", { name: "Add a passkey" })
		.getByRole("button", { name: "Create passkey" })
		.click();
	const confirm = page.getByTestId("step-up-dialog");
	await expect(confirm).toContainText("This change needs a recent sign-in");
	await confirm.getByRole("button", { name: "Cancel" }).click();
	await expect(confirm).toBeHidden();
	await expect(page).toHaveURL(/\/account\/security$/);
});
