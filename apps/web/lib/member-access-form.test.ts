import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type AccessProject,
	memberAccessValues,
	toggleEnvironment,
	toggleProject,
	toggleService,
} from "./member-access-form.ts";

const project: AccessProject = {
	projectId: "p1",
	environments: [
		{ environmentId: "e1", serviceIds: ["s1", "s2"] },
		{ environmentId: "e2", serviceIds: ["s3"] },
	],
};
const [e1, e2] = project.environments;
const empty = {
	accessedProjects: [],
	accessedEnvironments: [],
	accessedServices: [],
};

test("stored access becomes the form's values, missing flags off", () => {
	const values = memberAccessValues({
		accessedProjects: ["p1"],
		canCreateProjects: true,
		canDeleteEnvironments: null,
	});
	assert.deepEqual(values.accessedProjects, ["p1"]);
	assert.deepEqual(values.accessedServices, []);
	assert.equal(values.canCreateProjects, true);
	assert.equal(values.canDeleteEnvironments, false);
	assert.equal(values.canAccessToAPI, false);
});

test("a service ticks its environment and project", () => {
	assert.deepEqual(toggleService(empty, project, e1, "s2", true), {
		accessedProjects: ["p1"],
		accessedEnvironments: ["e1"],
		accessedServices: ["s2"],
	});
});

test("unticking an environment drops only its services", () => {
	const all = {
		accessedProjects: ["p1"],
		accessedEnvironments: ["e1", "e2"],
		accessedServices: ["s1", "s3"],
	};
	assert.deepEqual(toggleEnvironment(all, project, e1, false), {
		accessedProjects: ["p1"],
		accessedEnvironments: ["e2"],
		accessedServices: ["s3"],
	});
	assert.deepEqual(toggleEnvironment(empty, project, e2, true), {
		accessedProjects: ["p1"],
		accessedEnvironments: ["e2"],
		accessedServices: [],
	});
});

test("unticking a project drops everything under it", () => {
	assert.deepEqual(
		toggleProject(
			{
				accessedProjects: ["p1", "p2"],
				accessedEnvironments: ["e1", "x"],
				accessedServices: ["s3", "y"],
			},
			project,
			false,
		),
		{
			accessedProjects: ["p2"],
			accessedEnvironments: ["x"],
			accessedServices: ["y"],
		},
	);
});
