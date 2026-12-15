import list from "../../data/cloudflare-ips.json";

// Cloudflare's published edge ranges, from data/cloudflare-ips.json (refreshed
// by scripts/refresh-cloudflare-ranges.mjs). The analytics service reads the
// same file.
export const CLOUDFLARE_RANGES: readonly string[] = [
	...list.ipv4,
	...list.ipv6,
];

type Address = { family: 4 | 6; value: bigint };

const ipv4Value = (text: string): bigint | null => {
	const octets = text.split(".");
	if (octets.length !== 4) return null;
	let value = 0n;
	for (const octet of octets) {
		if (!/^\d{1,3}$/.test(octet) || Number(octet) > 255) return null;
		value = value * 256n + BigInt(octet);
	}
	return value;
};

const ipv6Value = (text: string): bigint | null => {
	let tail: bigint | null = null;
	let hex = text;
	const dotted = text.match(/:(\d+\.\d+\.\d+\.\d+)$/);
	if (dotted?.[1]) {
		tail = ipv4Value(dotted[1]);
		if (tail === null) return null;
		hex = `${text.slice(0, -dotted[1].length)}0:0`;
	}
	const halves = hex.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(":") : [];
	const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const gap = halves.length === 2 ? 8 - head.length - rest.length : 0;
	if (gap < (halves.length === 2 ? 1 : 0)) return null;
	const groups = [...head, ...Array<string>(gap).fill("0"), ...rest];
	if (groups.length !== 8) return null;
	let value = 0n;
	for (const group of groups) {
		if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
		value = value * 65536n + BigInt(`0x${group}`);
	}
	return tail === null ? value : value + tail;
};

const MAPPED_PREFIX = 0xffffn << 32n;

/** An IPv4 or IPv6 address as a number; `::ffff:a.b.c.d` counts as IPv4. */
export const parseAddress = (text: string): Address | null => {
	const trimmed = text.trim();
	if (!trimmed.includes(":")) {
		const value = ipv4Value(trimmed);
		return value === null ? null : { family: 4, value };
	}
	const value = ipv6Value(trimmed);
	if (value === null) return null;
	if (value >> 32n === 0xffffn) {
		return { family: 4, value: value - MAPPED_PREFIX };
	}
	return { family: 6, value };
};

type Network = Address & { mask: bigint };

const parseNetwork = (cidr: string): Network => {
	const [address, prefix] = cidr.split("/");
	const parsed = parseAddress(address ?? "");
	const width = parsed?.family === 4 ? 32n : 128n;
	const bits = BigInt(prefix ?? "");
	if (!parsed || bits < 0n || bits > width) {
		throw new Error(`Not a network: ${cidr}`);
	}
	const mask = ((1n << bits) - 1n) << (width - bits);
	return { ...parsed, value: parsed.value & mask, mask };
};

const NETWORKS = CLOUDFLARE_RANGES.map(parseNetwork);

export const isCloudflareAddress = (ip: string): boolean => {
	const address = parseAddress(ip);
	return (
		address !== null &&
		NETWORKS.some(
			(network) =>
				network.family === address.family &&
				(address.value & network.mask) === network.value,
		)
	);
};
