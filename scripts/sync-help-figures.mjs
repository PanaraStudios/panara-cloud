#!/usr/bin/env node
// Copies the approved help figures into the web app and describes them for
// the "?" drawer.
//
//   node scripts/sync-help-figures.mjs
//
// Each figure is the file help/<slug>/figure.html in the git tag
// fig-final/<slug>; it lands unchanged in apps/web/public/help/<slug>.html.
// apps/web/lib/help/figures.json gets each figure's title, step labels and
// page height at a range of widths. The heights are measured in headless
// Chromium (Playwright, from the web app's dev dependencies): a sandboxed
// frame cannot report its height to the panel, so the drawer sizes it from
// this table.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const web = `${root}apps/web/`;
const publicDir = `${web}public/help/`;
const manifest = `${web}lib/help/figures.json`;

// Frame widths the drawer can have: a phone's full width up to the 640 px
// breakpoint, and 419 px (the 420 px sheet less its border) above it.
const WIDTHS = [
	320, 340, 360, 375, 390, 400, 412, 419, 430, 460, 500, 560, 640,
];

const git = (...args) =>
	execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});

const slugs = git("tag", "--list", "fig-final/*")
	.split("\n")
	.map((tag) => tag.trim().replace(/^fig-final\//, ""))
	.filter((slug) => /^\d\d-[a-z0-9-]+$/.test(slug))
	.sort();
if (slugs.length === 0) {
	console.error(
		"No fig-final/<nn-slug> tags. Fetch them first:\n  git fetch origin 'refs/tags/fig-final/*:refs/tags/fig-final/*'",
	);
	process.exit(1);
}

const decode = (text) =>
	text
		.replaceAll("&amp;", "&")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'");

function describe(slug, html) {
	const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]?.trim();
	if (!title) throw new Error(`${slug}: the figure has no <title>`);
	// The step list lives in the figure's script, as JSON ("label":"…") or as
	// an object literal (label: "…").
	const steps = [...html.matchAll(/"?\blabel"?\s*:\s*"([^"\\]+)"/g)].map(
		(match) => decode(match[1]),
	);
	if (steps.length < 2) throw new Error(`${slug}: found no step labels`);
	return {
		slug,
		title: decode(title),
		steps,
		hidesButtonWithShot: shotOnlyHidesButton(html),
	};
}

// Each figure has a "Theme" button for viewing it on its own, which ?shot
// hides. In some figures ?shot also stills transitions, so the drawer passes
// it only where hiding the button is all it does.
function shotOnlyHidesButton(html) {
	const rules = [...html.matchAll(/([^{}]*\.shot\b[^{}]*)\{([^}]*)\}/g)];
	const onlyButton = rules.every(
		([, selectors, body]) =>
			/^\s*display\s*:\s*none\s*;?\s*$/.test(body) &&
			selectors
				.split(",")
				.every(
					(selector) =>
						!/\.shot\b/.test(selector) ||
						/\.shot\s+\.theme-toggle\s*$/.test(selector.trim()),
				),
	);
	const readByScript =
		/contains\("shot"\)|["'][^"']*\.shot\b[^"']*["']\s*\)/.test(
			html.replace(/<style[\s\S]*?<\/style>/g, ""),
		);
	return rules.length > 0 && onlyButton && !readByScript;
}

rmSync(publicDir, { recursive: true, force: true });
mkdirSync(publicDir, { recursive: true });
const figures = [];
for (const slug of slugs) {
	const html = git("show", `fig-final/${slug}:help/${slug}/figure.html`);
	writeFileSync(`${publicDir}${slug}.html`, html);
	figures.push(describe(slug, html));
}

const require = createRequire(`${web}package.json`);
const { chromium } = require("@playwright/test");
const browser = await chromium.launch();
try {
	for (const figure of figures) {
		const tallest = new Map(WIDTHS.map((width) => [width, 0]));
		for (const theme of ["light", "dark"]) {
			const page = await browser.newPage({
				viewport: { width: WIDTHS[0], height: 200 },
			});
			await page.goto(
				`file://${publicDir}${figure.slug}.html?theme=${theme}&bg=transparent`,
			);
			for (const width of WIDTHS) {
				await page.setViewportSize({ width, height: 200 });
				// The readout's text, and so the page's height, changes with
				// the step: sample the whole loop.
				const height = await page.evaluate(async () => {
					const fig = window.__figure;
					const duration = Number(fig?.duration) || 0;
					const frame = () =>
						new Promise((resolve) => requestAnimationFrame(resolve));
					await frame();
					await frame();
					let max = document.documentElement.scrollHeight;
					for (let t = 0; fig && t <= duration; t += 0.5) {
						fig.setTime(t);
						await frame();
						max = Math.max(max, document.documentElement.scrollHeight);
					}
					return max;
				});
				tallest.set(width, Math.max(tallest.get(width), height));
			}
			await page.close();
		}
		figure.heights = [...tallest];
		console.log(
			`${figure.slug}  ${figure.title}  (${figure.steps.length} steps)`,
		);
	}
} finally {
	await browser.close();
}

mkdirSync(`${web}lib/help`, { recursive: true });
writeFileSync(manifest, `${JSON.stringify(figures, null, "\t")}\n`);
execFileSync(
	`${root}node_modules/.bin/biome`,
	["format", "--write", manifest],
	{
		stdio: "ignore",
	},
);
const kept = readdirSync(publicDir).length;
console.log(`Wrote ${kept} figures to apps/web/public/help and figures.json`);
