import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import {
	figureHeight,
	HELP_TOPICS,
	helpTopic,
	topicForPath,
} from "./help/topics.ts";

const ENV = "/projects/p1/environment/e1";
const service = (kind: string, rest = "") =>
	`${ENV}/services/${kind}/s1${rest}`;

test("every figure has a topic and a page in public/help", () => {
	assert.equal(HELP_TOPICS.length, 15);
	for (const topic of HELP_TOPICS) {
		assert.ok(topic.caption.length > 20, topic.slug);
		assert.ok(topic.routes.length > 0, topic.slug);
		assert.ok(topic.steps.length >= 2, topic.slug);
		assert.ok(
			existsSync(new URL(`../public/help/${topic.slug}.html`, import.meta.url)),
			topic.slug,
		);
		assert.doesNotMatch(topic.caption, /Panara(?! Cloud)/);
	}
});

test("pages lead to their topic", () => {
	const cases: [string, string | undefined][] = [
		["/", "03-projects"],
		["/projects", "03-projects"],
		["/projects/p1", "03-projects"],
		["/projects/p1/settings/general", "03-projects"],
		[ENV, "03-projects"],
		[`${ENV}/variables`, "10-env-vars"],
		[`${ENV}/new/application`, "04-applications"],
		[`${ENV}/new/compose`, "05-compose"],
		[`${ENV}/new/database`, "06-databases"],
		[`${ENV}/new/template`, "18-templates"],
		[`${ENV}/new`, undefined],
		[service("application"), "04-applications"],
		[service("application", "/source"), "04-applications"],
		[service("application", "/deployments"), "04-applications"],
		[service("application", "/settings/domains"), "04-applications"],
		[service("application", "/deployments/d1"), "12-logs"],
		[service("application", "/logs"), "12-logs"],
		[service("application", "/metrics"), "12-logs"],
		[service("application", "/settings/environment"), "10-env-vars"],
		[service("application", "/settings/volumes"), "11-volumes"],
		[service("application", "/settings/volumes/new"), "11-volumes"],
		[service("application", "/settings/volume-backups/v1"), "11-volumes"],
		[service("application", "/settings/previews"), "13-previews"],
		[service("application", "/settings/previews/edit"), "13-previews"],
		[service("application", "/settings/schedules/new"), "14-schedules"],
		[service("compose"), "05-compose"],
		[service("compose", "/settings/general"), "05-compose"],
		[service("compose", "/settings/environment"), "10-env-vars"],
		[service("compose", "/logs"), "12-logs"],
		[
			service("compose", "/settings/volume-backups/database/new"),
			"06-databases",
		],
		[service("postgres"), "06-databases"],
		[service("redis", "/backups"), "06-databases"],
		[service("mysql", "/backups/restore"), "06-databases"],
		[service("redis", "/backups/volumes/new"), "11-volumes"],
		[service("mongo", "/settings/environment"), "10-env-vars"],
		[service("unknown"), undefined],
		["/servers", "08-servers"],
		["/servers/new", "08-servers"],
		["/servers/sv1", "08-servers"],
		["/servers/sv1/containers/c1/terminal", "08-servers"],
		["/servers/sv1/logs", "12-logs"],
		["/servers/sv1/monitoring/settings", "12-logs"],
		["/servers/sv1/volumes", "11-volumes"],
		["/activity/schedules", "14-schedules"],
		["/activity/schedules/x/edit", "14-schedules"],
		["/settings/notifications/n1", "15-notifications"],
		["/settings/members", "16-members"],
		["/settings/members/invite", "16-members"],
		["/settings/registries", "19-registries"],
		["/settings/registries/new", "19-registries"],
		["/settings/backups", "21-panel-backups"],
		["/settings", undefined],
		["/settings/general", undefined],
		["/account", undefined],
		["/login", undefined],
	];
	for (const [path, slug] of cases) {
		assert.equal(topicForPath(path)?.slug, slug, path);
	}
});

test("a query string or hash does not change the topic", () => {
	assert.equal(topicForPath("/servers/sv1/logs?x=1")?.slug, "12-logs");
	assert.equal(topicForPath("/settings/members#invite")?.slug, "16-members");
});

test("the frame is never shorter than the figure at the widths around it", () => {
	const topic = helpTopic("05-compose");
	assert.ok(topic);
	const at = new Map(topic.heights);
	assert.equal(figureHeight(topic, 419), at.get(419));
	const between = figureHeight(topic, 395);
	assert.equal(between, Math.max(at.get(390) ?? 0, at.get(400) ?? 0));
	assert.equal(figureHeight(topic, 200), topic.heights[0][1]);
	assert.equal(figureHeight(topic, 2000), topic.heights.at(-1)?.[1]);
});
