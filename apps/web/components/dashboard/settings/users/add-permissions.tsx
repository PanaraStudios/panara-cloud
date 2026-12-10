"use client";

import { api } from "@panara-cloud/backend/api";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef } from "react";
import { type UseFormReturn, useForm, useWatch } from "react-hook-form";
import { ServiceIcon } from "@/components/service/service-icon";
import { Checkbox } from "@/components/ui/checkbox";
import { Form } from "@/components/ui/form";
import {
	FormBar,
	FormBody,
	FormGroup,
	FormSkeleton,
	SwitchField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type AccessFlag,
	type AccessProject,
	type MemberAccessValues,
	memberAccessValues,
	toggleEnvironment,
	toggleProject,
	toggleService,
} from "@/lib/member-access-form";
import { isServiceKind } from "@/lib/navigation";
import { useOrganization } from "@/lib/organization";

type ProjectForPermissions = FunctionReturnType<
	typeof api.permissions.projects
>[number];
type Environment = ProjectForPermissions["environments"][number];

export const extractServices = (data: Environment | undefined) =>
	[...(data?.services ?? [])].sort((a, b) => b.createdAt - a.createdAt);

const flags: {
	name: AccessFlag;
	label: string;
	description?: string;
	group: "projects" | "org";
}[] = [
	{ name: "canCreateProjects", label: "Create projects", group: "projects" },
	{ name: "canDeleteProjects", label: "Delete projects", group: "projects" },
	{
		name: "canCreateEnvironments",
		label: "Create environments",
		group: "projects",
	},
	{
		name: "canDeleteEnvironments",
		label: "Delete environments",
		group: "projects",
	},
	{ name: "canCreateServices", label: "Create services", group: "projects" },
	{ name: "canDeleteServices", label: "Delete services", group: "projects" },
	{
		name: "canAccessToDocker",
		label: "Docker on servers",
		description: "Containers, images, volumes, networks.",
		group: "org",
	},
	{ name: "canAccessToTraefikFiles", label: "Traefik files", group: "org" },
	{ name: "canAccessToGitProviders", label: "Git providers", group: "org" },
	{ name: "canAccessToSSHKeys", label: "SSH keys", group: "org" },
	{
		name: "canAccessToAPI",
		label: "API keys",
		description: "Act through the API with their own keys.",
		group: "org",
	},
];

interface Props {
	userId: string;
	name: string;
}

const FORM_ID = "member-access-form";
const MEMBERS = "/settings/members";

/** Settings › Members › member: which projects, environments and services
    they see, and what they may do. */
export const MemberAccess = ({ userId, name }: Props) => {
	const { active } = useOrganization();
	const projects = useQuery(api.permissions.projects, {
		organizationId: active.id,
	});
	const data = useQuery(api.permissions.forMember, {
		organizationId: active.id,
		userId,
	});
	const stored = useMemo(
		() => (data ? memberAccessValues(data) : null),
		[data],
	);
	if (projects === undefined || stored === null) {
		return <FormSkeleton groups={2} />;
	}
	return (
		<MemberAccessForm
			userId={userId}
			name={name}
			projects={projects}
			stored={stored}
		/>
	);
};

function MemberAccessForm({
	userId,
	name,
	projects,
	stored,
}: Props & {
	projects: ProjectForPermissions[];
	stored: MemberAccessValues;
}) {
	const { active } = useOrganization();
	const assign = useMutation(api.permissions.assign);
	const form = useForm<MemberAccessValues>({ defaultValues: stored });

	// A live update of the saved access is taken in only while nothing has
	// been changed here.
	const seen = useRef(stored);
	useEffect(() => {
		if (seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const save = useFormSave<MemberAccessValues>({
		save: async (values) => {
			await assign({
				organizationId: active.id,
				userId,
				canCreateServices: values.canCreateServices,
				canCreateProjects: values.canCreateProjects,
				canDeleteServices: values.canDeleteServices,
				canDeleteProjects: values.canDeleteProjects,
				canDeleteEnvironments: values.canDeleteEnvironments,
				canAccessToTraefikFiles: values.canAccessToTraefikFiles,
				accessedProjects: values.accessedProjects,
				accessedEnvironments: values.accessedEnvironments,
				accessedServices: values.accessedServices,
				canAccessToDocker: values.canAccessToDocker,
				canAccessToAPI: values.canAccessToAPI,
				canAccessToSSHKeys: values.canAccessToSSHKeys,
				canAccessToGitProviders: values.canAccessToGitProviders,
				canCreateEnvironments: values.canCreateEnvironments,
			});
			form.reset(values);
		},
		success: "Access saved",
		failure: "Couldn't save the access",
	});

	const firstName = name.split(" ")[0] || "This member";
	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit)}
			>
				<FormBody>
					<FormGroup
						title="Project access"
						description={`${firstName} only sees what's ticked. New services in a fully ticked environment are included automatically.`}
					>
						<AccessTree form={form} projects={projects} />
					</FormGroup>
					<FormGroup
						title="Projects and services"
						description={`What ${firstName} can do inside the projects above.`}
					>
						{flags
							.filter((flag) => flag.group === "projects")
							.map((flag) => (
								<SwitchField
									key={flag.name}
									control={form.control}
									name={flag.name}
									label={flag.label}
									hint={flag.description}
								/>
							))}
					</FormGroup>
					<FormGroup
						title="Org-wide tools"
						description={`Sections ${firstName} can't use are hidden from their sidebar.`}
					>
						{flags
							.filter((flag) => flag.group === "org")
							.map((flag) => (
								<SwitchField
									key={flag.name}
									control={form.control}
									name={flag.name}
									label={flag.label}
									hint={flag.description}
								/>
							))}
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={false}
					submitLabel="Save"
					cancelHref={MEMBERS}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}

const asAccessProject = (project: ProjectForPermissions): AccessProject => ({
	projectId: project.projectId,
	environments: project.environments.map((environment) => ({
		environmentId: environment.environmentId,
		serviceIds: extractServices(environment).map((service) => service.id),
	})),
});

/** Projects, their environments and services, each with a box to tick.
    Ticking one ticks what it sits in; unticking one clears what is in it. */
function AccessTree({
	form,
	projects,
}: {
	form: UseFormReturn<MemberAccessValues>;
	projects: ProjectForPermissions[];
}) {
	const [accessedProjects, accessedEnvironments, accessedServices] = useWatch({
		control: form.control,
		name: ["accessedProjects", "accessedEnvironments", "accessedServices"],
	});
	const apply = (next: ReturnType<typeof toggleProject>) => {
		const options = { shouldDirty: true } as const;
		form.setValue("accessedProjects", next.accessedProjects, options);
		form.setValue("accessedEnvironments", next.accessedEnvironments, options);
		form.setValue("accessedServices", next.accessedServices, options);
	};
	const selection = {
		accessedProjects,
		accessedEnvironments,
		accessedServices,
	};
	if (projects.length === 0) {
		return <p className="text-muted-foreground text-sm">No projects yet.</p>;
	}
	return (
		<ul className="flex flex-col divide-y divide-border border-border border-y">
			{projects.map((project) => {
				const tree = asAccessProject(project);
				return (
					<li key={project.projectId} className="flex flex-col gap-2 py-3">
						<TickRow
							checked={accessedProjects.includes(project.projectId)}
							onCheckedChange={(checked) =>
								apply(toggleProject(selection, tree, checked))
							}
						>
							<span
								aria-hidden="true"
								className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted font-medium text-xs"
							>
								{project.name.charAt(0).toUpperCase()}
							</span>
							<span className="font-medium">{project.name}</span>
						</TickRow>
						<div className="ml-7 flex flex-col gap-2">
							{project.environments.length === 0 ? (
								<p className="text-muted-foreground text-sm">No environments</p>
							) : null}
							{project.environments.map((environment, index) => {
								const services = extractServices(environment);
								const env = tree.environments[index];
								return (
									<div
										key={environment.environmentId}
										className="flex flex-col gap-2 border-border border-l pl-4"
									>
										<TickRow
											checked={accessedEnvironments.includes(
												environment.environmentId,
											)}
											onCheckedChange={(checked) =>
												apply(toggleEnvironment(selection, tree, env, checked))
											}
										>
											<span>{environment.name}</span>
											<span className="text-[13px] text-muted-foreground">
												{services.length === 1
													? "1 service"
													: `${services.length} services`}
											</span>
										</TickRow>
										{services.length > 0 ? (
											<div className="ml-7 flex flex-wrap gap-x-5 gap-y-2">
												{services.map((service) => (
													<TickRow
														key={service.id}
														checked={accessedServices.includes(service.id)}
														onCheckedChange={(checked) =>
															apply(
																toggleService(
																	selection,
																	tree,
																	env,
																	service.id,
																	checked,
																),
															)
														}
													>
														{isServiceKind(service.type) ? (
															<ServiceIcon
																kind={service.type}
																className="text-muted-foreground"
															/>
														) : null}
														<span>{service.name}</span>
														<span className="text-[13px] text-muted-foreground">
															{service.type}
														</span>
													</TickRow>
												))}
											</div>
										) : null}
									</div>
								);
							})}
						</div>
					</li>
				);
			})}
		</ul>
	);
}

function TickRow({
	checked,
	onCheckedChange,
	children,
}: {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	children: React.ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the checkbox inside is the control
		<label className="flex w-fit min-w-0 cursor-pointer items-center gap-3 text-sm">
			<Checkbox
				checked={checked}
				onCheckedChange={(next) => onCheckedChange(next === true)}
			/>
			<span className="flex min-w-0 items-center gap-2">{children}</span>
		</label>
	);
}
