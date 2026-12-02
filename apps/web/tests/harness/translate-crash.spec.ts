import { expect, type Page, test } from "@playwright/test";

// Google Translate replaces a text node with <font>text</font> without telling
// React. A later insert or removal of a sibling then throws NotFoundError and
// the tree unmounts onto the error page.
async function mimicGoogleTranslate(page: Page, selector: string) {
	const wrapped = await page.locator(selector).evaluate((root) => {
		const nodes: Text[] = [];
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let current = walker.nextNode();
		while (current) {
			nodes.push(current as Text);
			current = walker.nextNode();
		}
		let count = 0;
		for (const node of nodes) {
			const value = node.nodeValue ?? "";
			if (!value.trim()) continue;
			const parent = node.parentNode;
			if (!parent || parent instanceof HTMLFontElement) continue;
			const font = document.createElement("font");
			parent.insertBefore(font, node);
			font.appendChild(node);
			count++;
		}
		return count;
	});
	expect(wrapped).toBeGreaterThan(0);
}

test("translated buttons and selects survive loading and value changes", async ({
	page,
}) => {
	const pageErrors: string[] = [];
	const warnings: string[] = [];
	page.on("pageerror", (error) => {
		pageErrors.push(error.message);
	});
	page.on("console", (message) => {
		if (message.type() === "warning") warnings.push(message.text());
	});
	await page.goto("/tests/harness/translate-harness.html");
	const deploy = page.getByRole("region", { name: "Deploy action" });
	const protocol = page.getByRole("region", { name: "Protocol" });
	await expect(deploy.getByRole("button", { name: "Deploy" })).toBeVisible();
	await expect(
		protocol.getByRole("combobox", { name: "Protocol" }),
	).toBeVisible();

	await mimicGoogleTranslate(page, '[aria-label="Deploy action"] button');
	await mimicGoogleTranslate(page, '[aria-label="Protocol"] [role="combobox"]');

	await expect(
		protocol.getByRole("combobox", { name: "Protocol" }),
	).toContainText("TCP");
	await protocol.getByRole("combobox", { name: "Protocol" }).click();
	await page.getByRole("option", { name: "Project alpha" }).click();
	await expect(
		protocol.getByRole("heading", { name: "Something went wrong." }),
	).toHaveCount(0);
	await expect(
		protocol.getByRole("combobox", { name: "Protocol" }),
	).toContainText("Project alpha");

	await deploy.getByRole("button", { name: "Deploy" }).click();
	await expect(
		deploy.getByRole("heading", { name: "Something went wrong." }),
	).toHaveCount(0);
	await expect(deploy.locator("[data-slot=button-spinner]")).toBeVisible();
	await expect(deploy.getByRole("button", { name: "Deploy" })).toBeVisible();
	expect(pageErrors).toEqual([]);

	// The stable button and select no longer make these calls. Probe them
	// directly so a development build still reports the softened path.
	await page.evaluate(() => {
		const orphan = document.createElement("span");
		document.body.removeChild(orphan);
		const reference = document.createElement("span");
		document.body.insertBefore(document.createElement("em"), reference);
	});
	expect(
		warnings.some((warning) => warning.includes("removeChild skipped")),
	).toBe(true);
	expect(
		warnings.some((warning) => warning.includes("insertBefore appended")),
	).toBe(true);
});
