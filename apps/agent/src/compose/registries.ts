import type { Host } from "../host/types";
import { quote } from "../lib/shell";
import { dockerLogin, type RegistryCredentials } from "../sources/docker";

export type ComposeRegistry = RegistryCredentials & { registryName?: string };

const CONFIG_PREFIX = "panara-cloud-docker-";

// A private folder for the job's docker config, with links to the user's
// plugins, builders and contexts. The panel host runs compose services of
// every organization, so one organization's saved logins must not stay
// behind for the others' deploys. Prints only the folder.
const createConfigScript = `src="\${DOCKER_CONFIG:-$HOME/.docker}"
dir=$(mktemp -d "\${TMPDIR:-/tmp}/${CONFIG_PREFIX}XXXXXXXX")
chmod 700 "$dir"
for entry in cli-plugins buildx contexts; do
	if [ -e "$src/$entry" ]; then ln -s "$src/$entry" "$dir/$entry"; fi
done
printf '%s' "$dir"`;

// The server's config.json in base64 when it is at most MAX_SOURCE_CONFIG
// bytes, TOO_BIG when it is larger, nothing without one: a read of its own,
// so a big config can't push the folder out of the bounded command output.
export const MAX_SOURCE_CONFIG = 1024 * 1024;
const TOO_BIG = "TOO_BIG";
const readConfigScript = `src="\${DOCKER_CONFIG:-$HOME/.docker}/config.json"
if [ -f "$src" ]; then
	if [ "$(wc -c < "$src")" -le ${MAX_SOURCE_CONFIG} ]; then base64 < "$src" | tr -d '\\n'; else printf ${TOO_BIG}; fi
fi`;

// What mktemp made from createConfigScript, and nothing else: the folder is
// written into and then removed with rm -rf.
const JOB_CONFIG_DIR = new RegExp(
	`^/(?:[^/\\n]+/)*${CONFIG_PREFIX}[A-Za-z0-9]{8}$`,
);

export const isJobConfigDir = (dir: string) =>
	JOB_CONFIG_DIR.test(dir) && !dir.split("/").some((part) => part === "..");

// Docker writes a login through the config's credsStore or credHelpers when
// it names one: into the server's shared keyring, where it would outlive the
// job. Without them, and only when `auths` is not empty, it keeps the login
// in this config.json: with no auths at all it looks for a helper on the
// PATH by itself (docker-credential-secretservice, -pass) and saves its
// name in the config. Docker reads keys without regard to case (Go's
// encoding/json), so "CredsStore" counts as credsStore, and every "Auths"
// variant fills the same map. The server's own logins kept in config.json
// carry over; ones kept in its helper don't.
// An `auths` entry that matches no registry, so docker never goes looking for
// a credential helper.
const NO_HELPER_MARKER = "panara-cloud.invalid";
const DROPPED_KEYS = new Set(["credsstore", "credhelpers"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const jobDockerConfig = (source: string): string => {
	let config: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(source);
		if (isObject(parsed)) config = parsed;
	} catch {}
	const rest: Record<string, unknown> = {};
	const auths: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(config)) {
		const lower = key.toLowerCase();
		if (DROPPED_KEYS.has(lower)) continue;
		if (lower === "auths") {
			if (isObject(value)) Object.assign(auths, value);
			continue;
		}
		rest[key] = value;
	}
	return `${JSON.stringify(
		{
			...rest,
			auths: Object.keys(auths).length > 0 ? auths : { [NO_HELPER_MARKER]: {} },
		},
		null,
		"\t",
	)}\n`;
};

// A job touches its folder while it runs, so one untouched for an hour was
// left by a job that never got to remove it (an agent that crashed or lost
// its connection to the server).
export const KEEP_ALIVE_MS = 10 * 60_000;
export const sweepScript = `find "\${TMPDIR:-/tmp}" -maxdepth 1 -type d -name '${CONFIG_PREFIX}*' -user "$(id -u)" -mmin +60 -exec rm -rf {} + 2>/dev/null || true`;

export const sweepDockerConfigs = async (host: Host) => {
	await host.exec(sweepScript).catch(() => {});
};

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

type Log = { line: (text: string) => void };

const removeDockerConfig = async (host: Host, dir: string, log: Log) => {
	const result = await host
		.exec(`rm -rf ${quote(dir)}`)
		.catch((error) => ({ code: null, output: errorMessage(error) }));
	if (result.code !== 0) {
		log.line(
			`⚠️ Could not remove the registry logins folder ${dir} (${result.output.trim() || `exit code ${result.code}`}); the next compose job on this server removes it once it is an hour old`,
		);
	}
};

// Runs `fn` with a docker config folder holding a login to each registry
// (null without registries, and fn uses the user's own config), and removes
// the folder however `fn` ends, a cancel during the logins included. A
// registry whose login fails is reported and skipped: the images may not
// need it.
export const withRegistryLogins = async <T>(
	host: Host,
	registries: ComposeRegistry[],
	log: Log,
	signal: AbortSignal | undefined,
	fn: (dir: string | null) => Promise<T>,
): Promise<T> => {
	await sweepDockerConfigs(host);
	if (registries.length === 0) return await fn(null);
	const dir = (await host.run(createConfigScript, { signal })).trim();
	if (!isJobConfigDir(dir)) {
		throw new Error(
			`Could not create a folder for the registry logins (got ${JSON.stringify(dir.slice(0, 200))})`,
		);
	}
	const keepAlive = setInterval(() => {
		void host.exec(`touch -c ${quote(dir)}`).catch(() => {});
	}, KEEP_ALIVE_MS);
	try {
		const encoded = (await host.run(readConfigScript, { signal })).trim();
		if (encoded === TOO_BIG) {
			log.line(
				`⚠️ The server's docker config is over ${MAX_SOURCE_CONFIG / 1024 / 1024} MiB; this job logs in without the registry logins kept in it`,
			);
		}
		await host.writeFile(
			`${dir}/config.json`,
			jobDockerConfig(
				encoded === TOO_BIG
					? ""
					: Buffer.from(encoded, "base64").toString("utf8"),
			),
			0o600,
		);
		for (const registry of registries) {
			const name = registry.registryUrl || "Docker Hub";
			log.line(`Logging in to ${name} as ${registry.username}`);
			try {
				await dockerLogin(host, registry, signal, dir);
			} catch (error) {
				if (signal?.aborted) throw error;
				log.line(`⚠️ Login to ${name} failed: ${errorMessage(error)}`);
			}
		}
		return await fn(dir);
	} finally {
		clearInterval(keepAlive);
		await removeDockerConfig(host, dir, log);
	}
};

// Points the scripts' `$DOCKER` at the job's docker config.
export const useDockerConfig = (dir: string | null): string[] =>
	dir ? [`DOCKER="$DOCKER --config ${quote(dir)}"`] : [];
