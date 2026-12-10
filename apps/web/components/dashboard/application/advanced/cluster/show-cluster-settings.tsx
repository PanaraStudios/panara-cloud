"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { useServiceRef } from "@/components/service-settings/use-service-ref";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	FieldRow,
	SectionActions,
	SelectField,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import { useQueryResult } from "@/lib/host-data";
import { LOCAL_SERVER_ID, serverUrl } from "@/lib/navigation";
import { useOrganization } from "@/lib/organization";
import Link from "@/lib/router/link";
import {
	type ClusterValues,
	clusterInput,
	clusterSchema,
	clusterValues,
	customizedSwarmSections,
	SWARM_SECTIONS,
} from "@/lib/swarm-settings-form";
import { FormNote, FormSection, NOTE_LINK } from "../../form-kit";
import type { ApplicationView } from "../../use-application";
import { useServiceSettings } from "../use-service-settings";
import { swarmSettingsUrl } from "./swarm-settings-page";

interface Props {
	id: string;
	type: "application" | "mariadb" | "mongo" | "mysql" | "postgres" | "redis";
}

/** Where replicas run: on the cluster of the service's server. Says how
    many nodes that is when the last reading of the cluster is at hand (it is
    not asked for again here) and the member may see it. */
function ReplicasNote({ serverId }: { serverId: Id<"servers"> | undefined }) {
	const server = useQueryResult(
		api.servers.get,
		serverId ? { serverId } : "skip",
	);
	const snapshot = useQueryResult(api.infra.snapshots.get, {
		serverId,
		kind: "swarmNodes",
	});
	let nodes: number | undefined;
	if (snapshot && !(snapshot instanceof Error) && snapshot.data) {
		try {
			const read = JSON.parse(snapshot.data) as { nodes?: unknown[] };
			nodes = read.nodes?.length || undefined;
		} catch {
			nodes = undefined;
		}
	}
	const name = !serverId
		? "the panel host"
		: server && !(server instanceof Error)
			? server.name
			: "its server";
	return (
		<>
			Replicas run on the cluster of {name}.{" "}
			{nodes === undefined
				? "With one node they all run on the same machine."
				: nodes === 1
					? "It has one node, so they all run on the same machine."
					: `They spread across its ${nodes} nodes.`}{" "}
			<Link
				href={serverUrl(serverId ?? LOCAL_SERVER_ID, "cluster")}
				className={NOTE_LINK}
			>
				{nodes === 1 ? "Add a node" : "Open the cluster"}
			</Link>
		</>
	);
}

/** The link to the Swarm settings page, with how many of its sections
    hold a setting of their own. */
function SwarmSettingsLink({ customized }: { customized: number }) {
	const ref = useServiceRef();
	if (!ref) return null;
	return (
		<>
			<span className="text-[13px] text-muted-foreground">
				{customized === 0
					? "All at Docker's defaults"
					: `${customized} of ${SWARM_SECTIONS.length} customized`}
			</span>
			<Button
				variant="outline"
				size="sm"
				nativeButton={false}
				render={<Link href={swarmSettingsUrl(ref)} />}
			>
				Cluster settings
			</Button>
		</>
	);
}

export const ShowClusterSettings = ({ id, type }: Props) => {
	const { active } = useOrganization();
	const { data } = useServiceSettings(id, type);
	const registries = useQuery(
		api.sources.registries.listNames,
		type === "application" ? { organizationId: active.id } : "skip",
	);
	const updateApplication = useMutation(api.applications.applications.update);
	const updateTargets = useMutation(
		api.applications.applications.updateTargets,
	);
	const updateDatabase = useMutation(api.databases.databases.update);

	const savedReplicas = data?.replicas;
	const savedRegistryId =
		data && "registryId" in data ? data.registryId : undefined;
	const stored = useMemo(
		() =>
			data
				? clusterValues({
						replicas: savedReplicas,
						registryId: savedRegistryId,
					})
				: null,
		[data, savedReplicas, savedRegistryId],
	);

	const form = useForm<ClusterValues>({
		defaultValues: stored ?? clusterValues({}),
		resolver: standardSchemaResolver(clusterSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// The saved values replace the fields only while nothing is typed; the
	// page polls the service, so they are compared by value.
	const storedKey = stored ? JSON.stringify(stored) : null;
	const seen = useRef<string | null>(null);
	useEffect(() => {
		if (!storedKey || seen.current === storedKey) return;
		seen.current = storedKey;
		if (!form.formState.isDirty)
			form.reset(JSON.parse(storedKey) as ClusterValues);
	}, [storedKey, form]);

	const save = useFormSave<ClusterValues>({
		save: async (values) => {
			const input = clusterInput(values);
			if (type === "application") {
				const application = data as ApplicationView | null | undefined;
				await updateApplication({
					applicationId: id as Id<"applications">,
					replicas: input.replicas,
				});
				const registryId = input.registryId as Id<"registries"> | undefined;
				if (registryId !== application?.registryId) {
					await updateTargets({
						applicationId: id as Id<"applications">,
						serverId: application?.serverId,
						buildServerId: application?.buildServerId,
						buildRegistryId: application?.buildRegistryId,
						registryId,
					});
				}
			} else {
				await updateDatabase({
					databaseId: id as Id<"databases">,
					replicas: input.replicas,
				});
			}
			form.reset(values);
		},
		success: () => ({
			title: "Replicas saved",
			description: "Redeploy to apply.",
		}),
		failure: "Couldn't save the replicas",
	});

	const noRegistry =
		type === "application" && registries && registries.length === 0;
	const registryOptions = [
		...(registries ?? []).map((registry) => ({
			value: registry._id,
			label: registry.registryName,
		})),
		{ value: "none", label: "None" },
	];

	return (
		<FormSection
			description="How many copies run, and the registry the cluster's nodes pull the image from. Redeploy to apply."
			actions={<SwarmSettingsLink customized={customizedSwarmSections(data)} />}
		>
			<Form {...form}>
				<form
					method="post"
					noValidate
					onSubmit={form.handleSubmit(save.submit)}
					className="flex min-w-0 flex-col gap-5"
				>
					<FieldRow>
						<TextField
							control={form.control}
							name="replicas"
							label="Replicas"
							inputMode="numeric"
							wide={!(type === "application" && !noRegistry)}
							hint={
								<ReplicasNote
									serverId={
										(data?.serverId ?? undefined) as Id<"servers"> | undefined
									}
								/>
							}
						/>
						{type === "application" && !noRegistry ? (
							<SelectField
								control={form.control}
								name="registryId"
								label="Registry"
								names="registry"
								options={registryOptions}
								placeholder={registries ? undefined : "Loading…"}
							/>
						) : null}
					</FieldRow>
					{noRegistry ? (
						<FormNote>
							Running on several nodes needs a registry.{" "}
							<Link href="/settings/registries/new" className={NOTE_LINK}>
								Add a registry
							</Link>
						</FormNote>
					) : null}
					<SectionActions error={save.error}>
						<Button
							type="submit"
							isLoading={save.saving}
							disabledReason={form.formState.isDirty ? undefined : "No changes"}
						>
							Save
						</Button>
					</SectionActions>
				</form>
			</Form>
		</FormSection>
	);
};
