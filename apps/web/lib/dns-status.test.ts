import assert from "node:assert/strict";
import { test } from "node:test";
import { dnsBadge } from "./dns-status.ts";

test("a domain that resolves to this server is ok", () => {
	assert.deepEqual(dnsBadge({ isValid: true, resolvedIp: "203.0.113.7" }), {
		kind: "ok",
		label: "DNS ok",
		title: "203.0.113.7",
	});
});

test("a known CDN stays ok and names the provider", () => {
	assert.equal(
		dnsBadge({
			isValid: true,
			cdnProvider: "Cloudflare",
			error: "Proxied by Cloudflare",
		}).label,
		"DNS ok · Cloudflare",
	);
});

test("an address that is not this server is a warning, not an error", () => {
	const badge = dnsBadge({
		isValid: true,
		ipMismatch: true,
		resolvedIp: "1.2.3.4",
		error:
			"Points to 1.2.3.4, not this server (203.0.113.7) — fine behind a proxy or load balancer",
	});
	assert.equal(badge.kind, "warning");
	assert.equal(badge.label, "Not this server");
	assert.match(badge.title ?? "", /fine behind a proxy or load balancer/);
	assert.match(badge.title ?? "", /1\.2\.3\.4/);
});

test("a domain that does not resolve stays an error", () => {
	assert.deepEqual(
		dnsBadge({
			isValid: false,
			error: "No DNS records found for shop.example.com",
		}),
		{
			kind: "invalid",
			label: "DNS invalid",
			title: "No DNS records found for shop.example.com",
		},
	);
});
