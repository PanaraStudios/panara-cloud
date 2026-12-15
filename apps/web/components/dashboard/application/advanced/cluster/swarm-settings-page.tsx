"use client";

import { SubPageHeader } from "@/components/service-settings/sections/kit";
import { useServiceRef } from "@/components/service-settings/use-service-ref";
import { FormBody, FormSkeleton } from "@/components/ui-kit/form";
import {
	isDatabaseKind,
	type ServiceRef,
	serviceSettingsUrl,
} from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { notFound } from "@/lib/router";
import { type ServiceType, useServiceSettings } from "../use-service-settings";
import {
	EndpointSpecForm,
	HealthCheckForm,
	LabelsForm,
	LogDriverForm,
	ModeForm,
	NetworkForm,
	PlacementForm,
	RestartPolicyForm,
	RollbackConfigForm,
	StopGracePeriodForm,
	UpdateConfigForm,
} from "./swarm-forms";

/** `settings/advanced/swarm`: a service's Swarm settings. */
export const swarmSettingsUrl = (ref: ServiceRef) =>
	serviceSettingsUrl(ref, "advanced/swarm");

/** Where the page was opened from: the cluster part of Advanced, opened. */
export const CLUSTER_ANCHOR = "replicas-and-cluster";

/** The eleven sections, each its own form with its own Save, in the order
    the old menu had them. */
function SwarmSections({ id, type }: { id: string; type: ServiceType }) {
	const { data } = useServiceSettings(id, type);
	if (!data) return <FormSkeleton groups={4} />;
	const props = { id, type };
	return (
		<FormBody>
			<HealthCheckForm {...props} />
			<RestartPolicyForm {...props} />
			<PlacementForm {...props} />
			<UpdateConfigForm {...props} />
			<RollbackConfigForm {...props} />
			<ModeForm {...props} />
			<NetworkForm {...props} />
			<LabelsForm {...props} />
			<StopGracePeriodForm {...props} />
			<EndpointSpecForm {...props} />
			<LogDriverForm {...props} />
		</FormBody>
	);
}

/** An application's or a database's Swarm settings as a page of its own
    (a compose stack and libsql have none). */
export function SwarmSettingsPage() {
	const ref = useServiceRef();
	const permissions = usePermissions();
	if (!ref) return null;
	const supported =
		ref.kind === "application" ||
		(isDatabaseKind(ref.kind) && ref.kind !== "libsql");
	if (!supported) notFound();
	if (!permissions.service.create) return null;
	const back = `${serviceSettingsUrl(ref, "advanced")}#${CLUSTER_ANCHOR}`;
	return (
		<div className="flex w-full flex-col gap-6 pb-16">
			<div className="flex min-w-0 flex-col gap-1">
				<SubPageHeader back={back} list="Advanced" title="Cluster settings" />
				<p className="text-muted-foreground text-sm">
					How Docker Swarm runs this service. Each section saves on its own, and
					a change applies on the next deploy.
				</p>
			</div>
			<SwarmSections id={ref.id} type={ref.kind as ServiceType} />
		</div>
	);
}
