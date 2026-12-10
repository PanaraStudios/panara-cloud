import assert from "node:assert/strict";
import { test } from "node:test";
import { serverNav, serviceNav } from "./navigation.ts";
import {
	favoriteRows,
	hasSectionMenu,
	isExpanded,
	openRows,
} from "./section-nav.ts";

const service = serviceNav({
	projectId: "p",
	environmentId: "e",
	kind: "application",
	id: "s",
}).map((item) => ({
	title: item.title,
	href: item.url,
	children: item.children?.map((child) => ({
		title: child.title,
		href: child.url,
	})),
}));
const base = "/projects/p/environment/e/services/application/s";

const open = (pathname: string, rows = service) => {
	const { current, parent } = openRows(pathname, rows);
	return [current?.title, parent?.title];
};

test("an area has a second sidebar; Home and the lists don't", () => {
	for (const path of [
		"/projects/p/environment/e",
		"/projects/p/settings",
		`${base}/logs`,
		"/servers/local",
		"/servers/abc/settings/docker",
		"/settings",
		"/settings/members",
		"/activity/schedules",
		"/activity/jobs/j1",
		"/account/security",
	]) {
		assert.equal(hasSectionMenu(path), true, path);
	}
	for (const path of [
		"/",
		"/projects",
		"/servers",
		"/servers/new",
		"/whats-new",
		"/setup",
	]) {
		assert.equal(hasSectionMenu(path), false, path);
	}
});

test("the open row is the longest match, and a page under a row keeps it", () => {
	assert.deepEqual(open(base), ["Overview", undefined]);
	assert.deepEqual(open(`${base}/logs`), ["Logs", undefined]);
	assert.deepEqual(open(`${base}/deployments/d1`), ["Deployments", undefined]);
	assert.deepEqual(open(`${base}/source`), ["Source", undefined]);
	assert.deepEqual(open("/elsewhere"), [undefined, undefined]);
});

test("a settings section opens under Settings, and Settings alone opens its first section", () => {
	assert.deepEqual(open(`${base}/settings/domains`), ["Domains", "Settings"]);
	assert.deepEqual(open(`${base}/settings/domains/new`), [
		"Domains",
		"Settings",
	]);
	assert.deepEqual(open(`${base}/settings`), ["General", "Settings"]);
});

test("a child with its parent's own URL opens with it (Traefik's config files)", () => {
	const rows = serverNav("x").map((item) => ({
		title: item.title,
		href: item.url,
		children: item.children?.map((child) => ({
			title: child.title,
			href: child.url,
		})),
	}));
	assert.deepEqual(open("/servers/x/traefik", rows), [
		"Config files",
		"Traefik",
	]);
	assert.deepEqual(open("/servers/x/traefik/ports", rows), [
		"Ports",
		"Traefik",
	]);
	assert.deepEqual(open("/servers/x/monitoring/settings", rows), [
		"Settings",
		"Monitoring",
	]);
	assert.deepEqual(open("/servers/x/monitoring", rows), [
		"Charts",
		"Monitoring",
	]);
	assert.deepEqual(open("/servers/x/containers/c1/logs", rows), [
		"Containers",
		undefined,
	]);
	assert.deepEqual(open("/servers/x/settings/docker", rows), [
		"Docker & builds",
		"Settings",
	]);
});

test("the row holding the open child is expanded unless folded by hand", () => {
	assert.equal(isExpanded("/a", "/a", {}), true);
	assert.equal(isExpanded("/a", "/a", { "/a": false }), false);
	assert.equal(isExpanded("/b", "/a", {}), false);
	assert.equal(isExpanded("/b", "/a", { "/b": true }), true);
	assert.equal(isExpanded("/b", undefined, {}), false);
});

const tree = {
	projects: [
		{
			projectId: "p1",
			name: "Storefront",
			environments: [
				{
					environmentId: "staging",
					isDefault: false,
					services: [{ id: "s2", type: "postgres", name: "db" }],
				},
				{
					environmentId: "prod",
					isDefault: true,
					services: [
						{ id: "s1", type: "application", name: "web" },
						{ id: "odd", type: "not-a-kind", name: "?" },
					],
				},
			],
		},
	],
	servers: [{ serverId: "v1", name: "edge" }],
};
const host = { hostName: "Panara Cloud host", withHost: true };

test("favourites keep the order pinned and link where their rows do", () => {
	const rows = favoriteRows(
		[
			{ kind: "server", targetId: "v1" },
			{ kind: "service", targetId: "s2" },
			{ kind: "project", targetId: "p1" },
			{ kind: "server", targetId: "local" },
		],
		tree,
		host,
	);
	assert.deepEqual(
		rows.map((row) => [row.kind, row.name, row.href]),
		[
			["server", "edge", "/servers/v1"],
			[
				"service",
				"db",
				"/projects/p1/environment/staging/services/postgres/s2",
			],
			["project", "Storefront", "/projects/p1/environment/prod"],
			["server", "Panara Cloud host", "/servers/local"],
		],
	);
});

test("favourites of things gone or out of reach don't show, nor do duplicates", () => {
	const rows = favoriteRows(
		[
			{ kind: "project", targetId: "gone" },
			{ kind: "service", targetId: "s1" },
			{ kind: "service", targetId: "s1" },
			{ kind: "service", targetId: "odd" },
			{ kind: "server", targetId: "v9" },
			{ kind: "server", targetId: "local" },
		],
		{ ...tree, servers: null },
		{ ...host, withHost: false },
	);
	assert.deepEqual(
		rows.map((row) => row.key),
		["service:s1"],
	);
});
