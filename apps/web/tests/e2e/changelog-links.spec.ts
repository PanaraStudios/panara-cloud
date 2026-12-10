import { expect, test } from "@playwright/test";
import { adminContext } from "./helpers";

const RELEASE_ANCHOR = /^https:\/\/cloud\.panara\.studio\/#v\d+-\d+-\d+$/;

// The changelog lives on the public site; the panel only links to it. The
// header's update link shows only while a newer release is available, which
// a test panel that never checked for updates doesn't have.
test("the changelog opens on the public site, and the header shows no update link", async ({
	browser,
}) => {
	const context = await adminContext(browser);
	const page = await context.newPage();
	await page.goto("/settings/updates");

	const view = page.getByRole("link", { name: "View changelog" });
	await expect(view).toHaveAttribute("href", RELEASE_ANCHOR);
	await expect(view).toHaveAttribute("target", "_blank");
	await expect(view).toHaveAttribute("rel", "noopener noreferrer");

	await expect(
		page.getByRole("link", { name: /^Update available/ }),
	).toHaveCount(0);

	await page.getByRole("button", { name: "Account menu" }).click();
	const item = page.getByRole("menuitem", { name: /^Changelog/ });
	await expect(item).toHaveAttribute("href", RELEASE_ANCHOR);
	await expect(item).toHaveAttribute("target", "_blank");
	await context.close();
});
