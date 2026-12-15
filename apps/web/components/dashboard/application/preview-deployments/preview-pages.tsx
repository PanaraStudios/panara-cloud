"use client";

import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useQuery } from "convex/react";
import { SubPageHeader } from "@/components/service-settings/sections/kit";
import { useServiceRef } from "@/components/service-settings/use-service-ref";
import { serviceSettingsUrl } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { PreviewDomainForm } from "./preview-domain-form";
import { PreviewSettingsForm } from "./preview-settings-form";

type ServiceRef = NonNullable<ReturnType<typeof useServiceRef>>;

/** `settings/previews/edit`: the settings every preview gets. */
export const previewSettingsUrl = (ref: ServiceRef) =>
	serviceSettingsUrl(ref, "previews/edit");

/** `settings/previews/<previewId>/domain`: one preview's domain. */
export const previewDomainUrl = (ref: ServiceRef, previewId: string) =>
	serviceSettingsUrl(ref, `previews/${previewId}/domain`);

function PreviewPage({
	title,
	children,
}: {
	title: string;
	children: (back: string, ref: ServiceRef) => React.ReactNode;
}) {
	const ref = useServiceRef();
	const permissions = usePermissions();
	if (ref?.kind !== "application" || !permissions.service.create) {
		return null;
	}
	const back = serviceSettingsUrl(ref, "previews");
	return (
		<div className="flex w-full flex-col gap-6 pb-16">
			<SubPageHeader back={back} list="Preview deployments" title={title} />
			{children(back, ref)}
		</div>
	);
}

export function PreviewSettingsPage() {
	return (
		<PreviewPage title="Edit preview settings">
			{(back, ref) => (
				<PreviewSettingsForm applicationId={ref.id} backHref={back} />
			)}
		</PreviewPage>
	);
}

export function PreviewDomainPage({ previewId }: { previewId: string }) {
	const preview = useQuery(api.applications.previews.get, {
		previewId: previewId as Id<"applicationPreviews">,
	});
	return (
		<PreviewPage
			title={preview?.domainId ? "Edit preview domain" : "New preview domain"}
		>
			{(back) => <PreviewDomainForm previewId={previewId} backHref={back} />}
		</PreviewPage>
	);
}
