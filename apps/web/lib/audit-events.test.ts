import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	AUDIT_ACTION_LABELS,
	type AuditRow,
	auditCsv,
	describeAuditEvent,
} from "./audit-events.ts";

const row = (fields: Partial<AuditRow>): AuditRow => ({
	at: Date.UTC(2026, 11, 2, 10, 30),
	actorType: "user",
	actorName: "Alex",
	actorEmail: "alex@example.test",
	action: "project.delete",
	outcome: "success",
	...fields,
});

test("every action the backend records has a sentence", () => {
	const source = readFileSync(
		new URL(
			"../../../packages/backend/convex/lib/auditActions.ts",
			import.meta.url,
		),
		"utf8",
	);
	const actions = [...source.matchAll(/^\t"([a-z_]+\.[a-z_]+)",$/gm)].map(
		(match) => match[1],
	);
	assert.ok(actions.length > 50);
	assert.deepEqual(
		actions.filter((action) => !(action in AUDIT_ACTION_LABELS)),
		[],
	);
	assert.deepEqual(
		Object.keys(AUDIT_ACTION_LABELS).filter(
			(action) => !actions.includes(action),
		),
		[],
	);
});

test("rows read as sentences", () => {
	assert.equal(
		describeAuditEvent(row({ targetName: "shop" })),
		"Alex deleted project shop",
	);
	assert.equal(
		describeAuditEvent(
			row({
				action: "service.delete",
				targetType: "compose",
				targetName: "stack",
			}),
		),
		"Alex deleted compose service stack",
	);
	assert.equal(
		describeAuditEvent(
			row({
				action: "member.role_change",
				targetName: "bob@example.test",
				details: { role: "admin" },
			}),
		),
		"Alex changed the role of bob@example.test to admin",
	);
	assert.equal(
		describeAuditEvent(
			row({
				actorType: "anonymous",
				actorName: undefined,
				action: "auth.sign_in_failed",
				details: { method: "password" },
			}),
		),
		"Someone as alex@example.test failed to sign in",
	);
	assert.equal(
		describeAuditEvent(
			row({
				actorType: "apiKey",
				actorName: "ci",
				action: "api_key.revoke",
				targetName: "old",
			}),
		),
		"API key ci revoked API key old",
	);
	assert.equal(
		describeAuditEvent(
			row({
				action: "auth.step_up",
				outcome: "failed",
				details: { method: "totp" },
			}),
		),
		"Alex failed to confirm their identity with an authenticator code",
	);
	assert.equal(
		describeAuditEvent(
			row({
				action: "organization.security_update",
				details: { requireStepUp: false },
			}),
		),
		'Alex turned off "Confirm identity for dangerous actions"',
	);
});

test("an action this version doesn't know still reads", () => {
	assert.equal(
		describeAuditEvent(row({ action: "future.thing" })),
		"Alex did future.thing",
	);
});

test("CSV quotes what needs it and keeps formulas as text", () => {
	const csv = auditCsv([
		row({
			targetName: '=HYPERLINK("http://evil")',
			userAgent: "Mozilla/5.0, (X11)",
			details: { added: "A, B" },
		}),
	]);
	const [header, line] = csv.trimEnd().split("\r\n");
	assert.match(header ?? "", /^Time \(UTC\),Event,Action,Outcome,Actor/);
	assert.match(header ?? "", /,Reported IP,/);
	assert.match(line ?? "", /^2026-12-02T10:30:00\.000Z,/);
	assert.match(line ?? "", /,"'=HYPERLINK\(""http:\/\/evil""\)",/);
	assert.match(line ?? "", /,"Mozilla\/5\.0, \(X11\)",/);
	assert.match(line ?? "", /,"{""added"":""A, B""}"$/);
	const padded = auditCsv([row({ targetName: "  \n@SUM(A1)" })]);
	assert.match(padded, /,"' {2}\n@SUM\(A1\)",/);
});
