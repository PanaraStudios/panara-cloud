import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import {
	AddIcon,
	CopyIcon,
	DeleteIcon,
	DeployIcon,
	FilterIcon,
	LogsIcon,
	NotificationsIcon,
	SaveIcon,
	TerminalIcon,
} from "../components/glyphs/index.ts";
import { actionIcon, plainLabel } from "./action-icons.ts";

test("an action gets the icon of its verb", () => {
	assert.equal(actionIcon("Deploy"), DeployIcon);
	assert.equal(actionIcon("Deploy 2 changes"), DeployIcon);
	assert.equal(actionIcon("Save ports"), SaveIcon);
	assert.equal(actionIcon("Add domain"), AddIcon);
	assert.equal(actionIcon("Delete project…"), DeleteIcon);
});

test("a later word can decide the icon", () => {
	assert.equal(actionIcon("View logs"), LogsIcon);
	assert.equal(actionIcon("Open terminal"), TerminalIcon);
});

test("labels that are no verb still find their icon", () => {
	assert.equal(actionIcon("Errors only"), FilterIcon);
	assert.equal(actionIcon("Notification channels"), NotificationsIcon);
	assert.equal(actionIcon("Force remove"), DeleteIcon);
	assert.equal(actionIcon("Get command"), TerminalIcon);
	assert.equal(actionIcon("Create only"), AddIcon);
	assert.equal(actionIcon("Copy command"), CopyIcon);
});

test("a label in progress keeps the icon of its action", () => {
	assert.equal(actionIcon("Saving…"), SaveIcon);
	assert.equal(actionIcon("Creating..."), AddIcon);
});

test("leaving a dialog and unknown labels get no icon", () => {
	for (const label of ["Cancel", "Close", "Done", "Next", "Last 3 days", ""]) {
		assert.equal(actionIcon(label), null);
	}
	assert.notEqual(actionIcon("Cancel invitation"), null);
});

test("only text-only children count as a label", () => {
	assert.equal(plainLabel("Deploy"), "Deploy");
	assert.equal(plainLabel(["Deploy ", 2, " changes"]), "Deploy 2 changes");
	assert.equal(plainLabel(["Deploy", createElement("svg")]), null);
	assert.equal(plainLabel(null), null);
});
