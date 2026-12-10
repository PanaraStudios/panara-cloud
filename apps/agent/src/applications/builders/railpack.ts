import { createHash } from "node:crypto";
import { type Block, ifThen, lines } from "../../infra/script";
import { quote } from "../../lib/shell";
import {
	appDirectory,
	type BuildInput,
	directoryGuard,
	exportSecrets,
	shellPairs,
} from "./utils";

// Changes whenever a build env value does, so BuildKit doesn't reuse layers
// built with the old values.
const secretsHash = (env: string[]) =>
	createHash("sha256").update(env.toSorted().join("")).digest("hex");

const envRecord = (pairs: string[]) =>
	Object.fromEntries(
		pairs.map((pair) => {
			const at = pair.indexOf("=");
			return [pair.slice(0, at), pair.slice(at + 1)];
		}),
	);

const option = (name: string, value: string) => [name, quote(value)];

const orFail = (command: string, message: string): Block => [
	`${command} || {`,
	[`echo "${message}" ;`, "exit 1;"],
	"}",
];

const INSTALL_RAILPACK: Block = ifThen(
	'! railpack --version 2>/dev/null | grep -q "$RAILPACK_VERSION"',
	[
		'echo "Installing railpack $RAILPACK_VERSION..." ;',
		'if [ "$(id -u)" -eq 0 ]; then SUDO_CMD=""; elif sudo -n true 2>/dev/null; then SUDO_CMD="sudo"; else SUDO_CMD=""; fi',
		...orFail(
			'$SUDO_CMD bash -c "$(curl -fsSL https://railpack.com/install.sh)"',
			"❌ Railpack install failed",
		),
	],
);

// Railpack build: `railpack prepare` writes a build plan that
// the railpack BuildKit frontend builds in a per-build buildx builder. A
// plan or info file that is a symlink is replaced, never written through.
export const railpackBuild = (input: BuildInput): string => {
	const directory = appDirectory(input);
	const plan = `${directory}/railpack-plan.json`;
	const info = `${directory}/railpack-info.json`;
	const builder = `railpack-${input.appName}-${input.nonce}`.slice(0, 63);
	const secrets = exportSecrets(envRecord(input.env));
	const prepare = [
		"prepare",
		quote(directory),
		...option("--plan-out", plan),
		...option("--info-out", info),
		...shellPairs(input.env).flatMap((pair) => ["--env", pair]),
	];
	const build = [
		"buildx",
		"build",
		...option("--builder", builder),
		...option("--build-arg", `secrets-hash=${secretsHash(input.env)}`),
		...(input.cleanCache
			? option("--build-arg", `cache-key=${input.nonce}`)
			: []),
		...option(
			"--build-arg",
			`BUILDKIT_SYNTAX=ghcr.io/railwayapp/railpack-frontend:v${input.railpackVersion}`,
		),
		...option("-f", plan),
		...option("--output", `type=docker,name=${input.appName}`),
		...secrets.keys.flatMap((key) =>
			option("--secret", `id=${key},env=${key}`),
		),
		quote(directory),
	];
	const steps: Block = [
		`export RAILPACK_VERSION=${quote(input.railpackVersion)}`,
		...INSTALL_RAILPACK,
		`docker buildx create --name ${quote(builder)} --driver docker-container >/dev/null || true`,
		`railpack_builder=${quote(builder)}`,
		`trap 'docker buildx rm "$railpack_builder" >/dev/null 2>&1 || true' EXIT`,
		"",
		`${directoryGuard(input.codeDir, plan)}rm -f ${quote(plan)} ${quote(info)};`,
		'echo "Preparing Railpack build plan..." ;',
		...orFail(`railpack ${prepare.join(" ")}`, "❌ Railpack prepare failed"),
		'echo "✅ Railpack prepare completed." ;',
		"",
		'echo "Building with Railpack frontend..." ;',
		...orFail(secrets.docker(build.join(" ")), "❌ Railpack build failed"),
		'echo "✅ Railpack build completed." ;',
	];
	return `\n${lines(steps, "  ")}\n`;
};
