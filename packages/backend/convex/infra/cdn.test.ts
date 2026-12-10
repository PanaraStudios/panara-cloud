import { expect, test } from "vitest";
import { BUNNY_CDN_IPS } from "./cdn";

const octets = (address: string) => address.split(".").map(Number);
const value = (address: string) =>
	octets(address).reduce((sum, octet) => sum * 256 + octet, 0);

test("the generated edge list holds plain addresses in numeric order", () => {
	const addresses = [...BUNNY_CDN_IPS];
	expect(addresses.length).toBeGreaterThan(100);
	const ipv4 = addresses.filter((address) => !address.includes(":"));
	for (const address of ipv4) {
		expect(address).toMatch(/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/);
		expect(octets(address).every((octet) => octet <= 255)).toBe(true);
	}
	expect(ipv4).toEqual([...ipv4].sort((a, b) => value(a) - value(b)));
	// IPv4 comes first; anything after it is IPv6, lower case as DNS answers are.
	const ipv6 = addresses.slice(ipv4.length);
	for (const address of ipv6)
		expect(address).toMatch(/^[0-9a-f.]*:[0-9a-f:.]+$/);
});
