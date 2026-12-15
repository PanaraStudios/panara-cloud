import { expect, test } from "@playwright/test";

test("a domain behind a load balancer warns instead of failing DNS", async ({
	page,
}) => {
	await page.goto("/tests/harness/dns-status-harness.html");

	const match = page.getByRole("region", { name: "Matching DNS" });
	await expect(match.getByText("DNS ok")).toBeVisible();
	await expect(match.getByText("DNS invalid")).toHaveCount(0);

	const warning = page
		.getByRole("region", { name: "Load balancer" })
		.getByText("Not this server");
	await expect(warning).toBeVisible();
	await expect(warning).toHaveAttribute(
		"title",
		/Points to 1\.2\.3\.4, not this server \(203\.0\.113\.7\) — fine behind a proxy or load balancer/,
	);
	await expect(warning).toHaveClass(/text-warning/);

	const invalid = page
		.getByRole("region", { name: "Unresolvable" })
		.getByText("DNS invalid");
	await expect(invalid).toBeVisible();
	await expect(invalid).toHaveAttribute(
		"title",
		"No DNS records found for shop.example.com",
	);
	await expect(invalid).toHaveClass(/text-destructive/);
});
