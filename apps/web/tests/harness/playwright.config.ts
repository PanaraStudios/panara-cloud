import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:3100";
const webRoot = path.resolve(import.meta.dirname, "../..");

// These pages exist only on the Vite dev server. They stay out of tests/e2e
// so `pnpm test:e2e` does not run them against a built panel.
export default defineConfig({
	testDir: ".",
	testMatch: "*.spec.ts",
	fullyParallel: false,
	workers: 1,
	timeout: 60_000,
	expect: { timeout: 15_000 },
	reporter: [["list"]],
	outputDir: path.join(webRoot, "test-results"),
	use: {
		...devices["Desktop Chrome"],
		baseURL,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
	webServer: {
		command: "pnpm exec vite --host 127.0.0.1 --port 3100 --strictPort",
		cwd: webRoot,
		url: `${baseURL}/tests/harness/translate-harness.html`,
		reuseExistingServer: false,
		timeout: 60_000,
	},
});
