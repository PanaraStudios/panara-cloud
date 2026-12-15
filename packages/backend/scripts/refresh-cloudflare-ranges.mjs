// Rewrites data/cloudflare-ips.json from Cloudflare's published edge ranges.
// The analytics service (Rust), the agent and the backend all read that one
// file; nothing fetches the list at runtime.
//
//   node scripts/refresh-cloudflare-ranges.mjs                 fetch both lists
//   node scripts/refresh-cloudflare-ranges.mjs --input v4 v6   read local copies
import { readFile, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";

const SOURCES = {
	ipv4: "https://www.cloudflare.com/ips-v4",
	ipv6: "https://www.cloudflare.com/ips-v6",
};
const TARGET = new URL("../data/cloudflare-ips.json", import.meta.url);

// One bad line means the source changed shape, and a partial list would
// silently stop recognising edges, so the whole refresh fails instead.
const cleanRanges = (text, family) => {
	const lines = text.split(/\s+/).filter(Boolean);
	if (lines.length === 0) throw new Error(`The IPv${family} list is empty`);
	const ranges = lines.map((line) => {
		const [address, prefix, ...rest] = line.toLowerCase().split("/");
		const bits = Number(prefix);
		const max = family === 4 ? 32 : 128;
		if (
			rest.length > 0 ||
			isIP(address) !== family ||
			!/^\d+$/.test(prefix ?? "") ||
			bits > max
		) {
			throw new Error(`Not an IPv${family} range: ${JSON.stringify(line)}`);
		}
		return `${address}/${bits}`;
	});
	return [...new Set(ranges)];
};

const fetchText = async (url) => {
	const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return response.text();
};

const main = async () => {
	const inputFlag = process.argv.indexOf("--input");
	const inputs =
		inputFlag === -1 ? null : process.argv.slice(inputFlag + 1, inputFlag + 3);
	if (inputs && inputs.length !== 2)
		throw new Error("--input needs the IPv4 and the IPv6 file");
	const [v4, v6] = inputs
		? await Promise.all(inputs.map((path) => readFile(path, "utf8")))
		: await Promise.all([fetchText(SOURCES.ipv4), fetchText(SOURCES.ipv6)]);
	const list = {
		sources: [SOURCES.ipv4, SOURCES.ipv6],
		updated: new Date().toISOString().slice(0, 10),
		ipv4: cleanRanges(v4, 4),
		ipv6: cleanRanges(v6, 6),
	};
	const json = JSON.stringify(list, null, "\t");
	await writeFile(TARGET, `${json}\n`);
	console.log(
		`${list.ipv4.length} IPv4 and ${list.ipv6.length} IPv6 ranges written to ${fileURLToPath(TARGET)}`,
	);
};

await main();
