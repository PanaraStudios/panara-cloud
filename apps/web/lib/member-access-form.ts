/* The member access form (Settings › Members › member): which projects,
   environments and services a member sees, and what they may do there. */

export const ACCESS_FLAGS = [
	"canCreateProjects",
	"canDeleteProjects",
	"canCreateEnvironments",
	"canDeleteEnvironments",
	"canCreateServices",
	"canDeleteServices",
	"canAccessToDocker",
	"canAccessToTraefikFiles",
	"canAccessToGitProviders",
	"canAccessToSSHKeys",
	"canAccessToAPI",
] as const;

export type AccessFlag = (typeof ACCESS_FLAGS)[number];

export type MemberAccessValues = {
	accessedProjects: string[];
	accessedEnvironments: string[];
	accessedServices: string[];
} & Record<AccessFlag, boolean>;

type StoredAccess = {
	accessedProjects?: string[] | null;
	accessedEnvironments?: string[] | null;
	accessedServices?: string[] | null;
} & Partial<Record<AccessFlag, boolean | null>>;

export function memberAccessValues(
	stored: StoredAccess | null | undefined,
): MemberAccessValues {
	const values = {
		accessedProjects: [...(stored?.accessedProjects ?? [])],
		accessedEnvironments: [...(stored?.accessedEnvironments ?? [])],
		accessedServices: [...(stored?.accessedServices ?? [])],
	} as MemberAccessValues;
	for (const flag of ACCESS_FLAGS) values[flag] = stored?.[flag] ?? false;
	return values;
}

/** A project as the tree shows it: its environments and their services. */
export type AccessProject = {
	projectId: string;
	environments: { environmentId: string; serviceIds: string[] }[];
};

type Selection = Pick<
	MemberAccessValues,
	"accessedProjects" | "accessedEnvironments" | "accessedServices"
>;

const without = (list: string[], drop: string[]) =>
	list.filter((id) => !drop.includes(id));
const withId = (list: string[], id: string) =>
	list.includes(id) ? list : [...list, id];

/** Ticking a project adds it; unticking it drops its environments and
    services too. */
export function toggleProject(
	selection: Selection,
	project: AccessProject,
	checked: boolean,
): Selection {
	if (checked) {
		return {
			...selection,
			accessedProjects: withId(selection.accessedProjects, project.projectId),
		};
	}
	const environments = project.environments.map((env) => env.environmentId);
	const services = project.environments.flatMap((env) => env.serviceIds);
	return {
		accessedProjects: without(selection.accessedProjects, [project.projectId]),
		accessedEnvironments: without(selection.accessedEnvironments, environments),
		accessedServices: without(selection.accessedServices, services),
	};
}

/** Ticking an environment ticks its project; unticking it drops its
    services. */
export function toggleEnvironment(
	selection: Selection,
	project: AccessProject,
	environment: AccessProject["environments"][number],
	checked: boolean,
): Selection {
	if (checked) {
		return {
			...selection,
			accessedEnvironments: withId(
				selection.accessedEnvironments,
				environment.environmentId,
			),
			accessedProjects: withId(selection.accessedProjects, project.projectId),
		};
	}
	return {
		...selection,
		accessedEnvironments: without(selection.accessedEnvironments, [
			environment.environmentId,
		]),
		accessedServices: without(
			selection.accessedServices,
			environment.serviceIds,
		),
	};
}

/** Ticking a service ticks its environment and project; unticking it
    leaves them. */
export function toggleService(
	selection: Selection,
	project: AccessProject,
	environment: AccessProject["environments"][number],
	serviceId: string,
	checked: boolean,
): Selection {
	if (!checked) {
		return {
			...selection,
			accessedServices: without(selection.accessedServices, [serviceId]),
		};
	}
	return {
		accessedServices: withId(selection.accessedServices, serviceId),
		accessedEnvironments: withId(
			selection.accessedEnvironments,
			environment.environmentId,
		),
		accessedProjects: withId(selection.accessedProjects, project.projectId),
	};
}
