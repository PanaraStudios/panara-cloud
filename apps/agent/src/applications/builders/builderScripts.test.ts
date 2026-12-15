import { describe, test } from "vitest";
import { goldenFile } from "../../testing/golden";
import { railpackBuild } from "./railpack";
import { staticBuild } from "./static";
import type { BuildInput } from "./utils";

const golden = goldenFile(`${__dirname}/builderScripts.golden.json`);

const base: BuildInput = {
	appName: "web-abc123",
	codeDir: "/etc/panara-cloud/applications/web-abc123/code",
	buildType: "railpack",
	buildPath: "",
	dockerfile: "Dockerfile",
	isStaticSpa: false,
	railpackVersion: "0.9.1",
	herokuVersion: "24",
	cleanCache: false,
	createEnvFile: false,
	env: [],
	buildArgs: [],
	buildSecrets: {},
	nonce: "n0nce",
};

const CASES: Record<string, Partial<BuildInput>> = {
	plain: {},
	everything: {
		buildPath: "apps/site",
		cleanCache: true,
		env: ["B=two words", "A=1", "QUOTE=it's", "EMPTY="],
		publishDirectory: "dist",
		isStaticSpa: true,
		buildArgs: ["X=1"],
		buildSecrets: { TOKEN: "s" },
	},
	longName: { appName: "a".repeat(70) },
	spa: { isStaticSpa: true, createEnvFile: true, env: ["A=1"] },
	publish: { publishDirectory: "public/out" },
};

describe("builder scripts", () => {
	for (const [name, over] of Object.entries(CASES)) {
		test(name, () => {
			golden(`railpack-${name}`, railpackBuild({ ...base, ...over }));
			golden(
				`static-${name}`,
				staticBuild({ ...base, buildType: "static", ...over }),
			);
		});
	}
});
