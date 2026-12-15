import { describe, expect, test } from "vitest";
import list from "../../data/cloudflare-ips.json";
import {
	CLOUDFLARE_RANGES,
	isCloudflareAddress,
	parseAddress,
} from "./cloudflare";

describe("Cloudflare ranges", () => {
	test("the list holds both families, each entry a network", () => {
		expect(list.ipv4.length).toBeGreaterThan(0);
		expect(list.ipv6.length).toBeGreaterThan(0);
		for (const range of list.ipv4) {
			expect(parseAddress(range.split("/")[0] ?? "")?.family).toBe(4);
		}
		for (const range of list.ipv6) {
			expect(parseAddress(range.split("/")[0] ?? "")?.family).toBe(6);
		}
		expect(CLOUDFLARE_RANGES).toHaveLength(list.ipv4.length + list.ipv6.length);
	});

	test("addresses inside a published range match, others don't", () => {
		expect(isCloudflareAddress("104.16.0.1")).toBe(true);
		expect(isCloudflareAddress("172.71.255.255")).toBe(true);
		expect(isCloudflareAddress("172.72.0.0")).toBe(false);
		expect(isCloudflareAddress("2606:4700:10::6816:1")).toBe(true);
		expect(isCloudflareAddress("2a06:98c0:3600::103")).toBe(true);
		expect(isCloudflareAddress("2A06:98C7:FFFF::1")).toBe(true);
		expect(isCloudflareAddress("2a06:98c8::1")).toBe(false);
		expect(isCloudflareAddress("::ffff:104.16.0.1")).toBe(true);
		expect(isCloudflareAddress("8.8.8.8")).toBe(false);
		expect(isCloudflareAddress("2001:db8::1")).toBe(false);
	});

	test("anything that isn't an address is not Cloudflare", () => {
		for (const text of [
			"",
			"unknown",
			"104.16.0",
			"104.16.0.256",
			"104.16.0.1/13",
			"2606:4700::1::2",
			"2606:4700:0:0:0:0:0:0:1",
			"fe80::1%eth0",
		]) {
			expect(isCloudflareAddress(text)).toBe(false);
		}
	});

	test("parses compressed and dotted IPv6 forms", () => {
		expect(parseAddress("::")).toEqual({ family: 6, value: 0n });
		expect(parseAddress("::1")).toEqual({ family: 6, value: 1n });
		expect(parseAddress("1::")).toEqual({ family: 6, value: 1n << 112n });
		expect(parseAddress("::ffff:192.0.2.1")).toEqual({
			family: 4,
			value: 0xc0000201n,
		});
		expect(parseAddress("64:ff9b::192.0.2.1")?.family).toBe(6);
	});
});
