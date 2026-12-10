// Regenerates convex/infra/cdn.ts from Bunny CDN's public edge server list.
//
//   node scripts/refresh-cdn-addresses.mjs            fetch the list
//   node scripts/refresh-cdn-addresses.mjs --input f  read it from a file (a
//                                                     JSON array, or one
//                                                     address per line)
import { readFile, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";

const SOURCE = "https://bunnycdn.com/api/system/edgeserverlist";
const TARGET = new URL("../convex/infra/cdn.ts", import.meta.url);
const SCRIPT = "packages/backend/scripts/refresh-cdn-addresses.mjs";

const ipv4Value = (address) =>
	address.split(".").reduce((value, octet) => value * 256n + BigInt(octet), 0n);

const ipv6Value = (address) => {
	// A dotted tail ("::ffff:192.0.2.1") stands for the last two groups.
	const dotted = address.match(/[0-9.]+$/)?.[0] ?? "";
	const tail = dotted.includes(".") ? ipv4Value(dotted) : null;
	const hex =
		tail === null
			? address
			: `${address.slice(0, -dotted.length)}${(tail >> 16n).toString(16)}:${(tail & 0xffffn).toString(16)}`;
	const [head, rest] = hex.split("::");
	const leading = head ? head.split(":") : [];
	const trailing = rest ? rest.split(":") : [];
	const gap = rest === undefined ? 0 : 8 - leading.length - trailing.length;
	return [...leading, ...Array(gap).fill("0"), ...trailing].reduce(
		(value, group) => value * 65536n + BigInt(`0x${group}`),
		0n,
	);
};

const sortKey = (address) =>
	isIP(address) === 4
		? { family: 4, value: ipv4Value(address) }
		: { family: 6, value: ipv6Value(address) };

// Every entry must be an address: one bad line means the source changed shape,
// and a partial list would silently stop recognising edges.
const cleanAddresses = (entries) => {
	if (!Array.isArray(entries) || entries.length === 0)
		throw new Error("The edge server list is empty or not a list");
	const addresses = entries.map((entry) => {
		const address = typeof entry === "string" ? entry.trim().toLowerCase() : "";
		if (isIP(address) === 0)
			throw new Error(`Not an IP address: ${JSON.stringify(entry)}`);
		return address;
	});
	return [...new Set(addresses)]
		.map((address) => ({ address, ...sortKey(address) }))
		.sort(
			(a, b) =>
				a.family - b.family ||
				(a.value < b.value ? -1 : Number(a.value > b.value)),
		)
		.map(({ address }) => address);
};

const parseEntries = (text) => {
	const trimmed = text.trim();
	if (trimmed.startsWith("[")) return JSON.parse(trimmed);
	return trimmed.split(/\s+/).filter(Boolean);
};

const fetchEntries = async () => {
	const response = await fetch(SOURCE, {
		headers: { accept: "application/json" },
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new Error(`${SOURCE} answered ${response.status}`);
	return parseEntries(await response.text());
};

const renderModule = (addresses, origin) =>
	[
		"// Generated file, do not edit by hand. Written by",
		`// ${SCRIPT}.`,
		`// Bunny CDN edge server addresses, ${origin}`,
		"export const BUNNY_CDN_IPS: ReadonlySet<string> = new Set([",
		...addresses.map((address) => `\t${JSON.stringify(address)},`),
		"]);",
		"",
	].join("\n");

const main = async () => {
	const inputFlag = process.argv.indexOf("--input");
	const input = inputFlag === -1 ? null : process.argv[inputFlag + 1];
	if (inputFlag !== -1 && !input) throw new Error("--input needs a file path");
	const today = new Date().toISOString().slice(0, 10);
	const entries = input
		? parseEntries(await readFile(input, "utf8"))
		: await fetchEntries();
	const addresses = cleanAddresses(entries);
	const origin = input
		? `written on ${today} from a local copy of\n// ${SOURCE}`
		: `fetched on ${today} from\n// ${SOURCE}`;
	await writeFile(TARGET, renderModule(addresses, origin));
	console.log(
		`${addresses.length} addresses written to ${fileURLToPath(TARGET)}`,
	);
};

await main();
