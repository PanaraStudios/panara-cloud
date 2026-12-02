import { expect, test } from "@playwright/test";
import {
	addVirtualAuthenticator,
	ageSessions,
	createAccount,
	expectHome,
	PASSWORD,
	signIn,
	signOut,
} from "./helpers";

test("passkeys: add, sign in without a password, rename, delete", async ({
	context,
	page,
}) => {
	await addVirtualAuthenticator(context, page);
	await createAccount(page, "passkey");

	await page.goto("/account/security");
	await expect(
		page.getByText("You haven't added any passkeys yet."),
	).toBeVisible();
	await page.getByRole("button", { name: "Add a passkey" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Passkey name").fill("Test key");
	await dialog.getByRole("button", { name: "Create passkey" }).click();
	// The session came from the verification link, not a password: adding a
	// way to sign in asks to confirm first.
	const confirm = page.getByTestId("step-up-dialog");
	await confirm.getByLabel("Password").fill(PASSWORD);
	await confirm.getByRole("button", { name: "Confirm" }).click();
	await expect(confirm).toBeHidden();
	await expect(dialog).toBeHidden();
	const passkeys = page.getByRole("list", { name: "Your passkeys" });
	const passkey = (name: string) =>
		passkeys.getByRole("listitem").filter({ hasText: name });
	await expect(passkey("Test key")).toBeVisible();

	await signOut(page);
	await page.getByRole("button", { name: "Sign in with a passkey" }).click();
	await expectHome(page);

	await page.goto("/account/security");
	await passkey("Test key").getByRole("button", { name: "Rename" }).click();
	await expect(dialog.getByLabel("Passkey name")).toHaveValue("Test key");
	await dialog.getByLabel("Passkey name").fill("Work laptop");
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toBeHidden();
	await expect(passkey("Work laptop")).toBeVisible();
	await expect(passkey("Test key")).toHaveCount(0);

	await passkey("Work laptop").getByRole("button", { name: "Delete" }).click();
	await expect(dialog).toContainText("Work laptop");
	await dialog.getByRole("button", { name: "Delete passkey" }).click();
	await expect(dialog).toBeHidden();
	await expect(
		page.getByText("You haven't added any passkeys yet."),
	).toBeVisible();
});

test("adding a passkey: a fresh password sign-in goes straight through, an old session confirms first", async ({
	context,
	page,
}) => {
	await addVirtualAuthenticator(context, page);
	const account = await createAccount(page, "passkeyage");
	const confirm = page.getByTestId("step-up-dialog");
	const dialog = page.getByRole("dialog", { name: "Add a passkey" });
	const add = async (name: string) => {
		await page.goto("/account/security");
		await page.getByRole("button", { name: "Add a passkey" }).click();
		await dialog.getByLabel("Passkey name").fill(name);
		await dialog.getByRole("button", { name: "Create passkey" }).click();
	};
	const passkeys = page.getByRole("list", { name: "Your passkeys" });

	await signOut(page);
	await signIn(page, account.email);
	await expectHome(page);
	await add("Fresh key");
	await expect(dialog).toBeHidden();
	await expect(confirm).toHaveCount(0);
	await expect(passkeys.getByText("Fresh key")).toBeVisible();
	// One passkey per authenticator: remove it before adding the next.
	await passkeys
		.getByRole("listitem")
		.filter({ hasText: "Fresh key" })
		.getByRole("button", { name: "Delete" })
		.click();
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Delete passkey" })
		.click();
	await expect(passkeys.getByText("Fresh key")).toHaveCount(0);

	ageSessions(account.email);
	await add("Old session key");
	await expect(confirm).toContainText("This change needs a recent sign-in");
	await confirm.getByLabel("Password").fill(PASSWORD);
	await confirm.getByRole("button", { name: "Confirm" }).click();
	await expect(confirm).toBeHidden();
	await expect(dialog).toBeHidden();
	await expect(passkeys.getByText("Old session key")).toBeVisible();
});
