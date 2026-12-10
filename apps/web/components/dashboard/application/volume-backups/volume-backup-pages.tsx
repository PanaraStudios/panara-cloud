"use client";

import { ArchiveIcon } from "@/components/glyphs";
import { useService } from "@/components/service/service-context";
import { SubPageHeader } from "@/components/service-settings/sections/kit";
import { AccessDeniedState, EmptyState } from "@/components/ui-kit/primitives";
import {
	isDatabaseKind,
	type ServiceRef,
	serviceSettingsUrl,
	serviceUrl,
} from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { VolumeBackupForm } from "./handle-volume-backups";
import type { VolumeBackupServiceType } from "./use-volume-owner";

/** Where a volume backup is created (no id) or edited: an application's or
    a stack's settings, or a database's Backups page. */
export const volumeBackupUrl = (
	ref: ServiceRef,
	type: VolumeBackupServiceType,
	volumeBackupId?: string,
) =>
	type === "application" || type === "compose"
		? serviceSettingsUrl(ref, `volume-backups/${volumeBackupId ?? "new"}`)
		: serviceUrl(ref, `backups/volumes/${volumeBackupId ?? "new"}`);

/** `S/backups/volumes/new`, `S/backups/volumes/<id>`: a database's volume
    (Redis keeps its data this way). */
export function DatabaseVolumeBackupPage({
	volumeBackupId,
}: {
	volumeBackupId?: string;
}) {
	const { service } = useService();
	const permissions = usePermissions();
	const back = serviceUrl(service.ref, "backups");
	if (!isDatabaseKind(service.kind)) {
		return (
			<EmptyState
				icon={ArchiveIcon}
				title="No volume backups here"
				description="Volume backups of applications and stacks are in their Settings."
			/>
		);
	}
	if (
		!(volumeBackupId
			? permissions.volumeBackup.update
			: permissions.volumeBackup.create)
	) {
		return (
			<AccessDeniedState
				what="volume backups"
				backHref={back}
				backLabel="Back to backups"
			/>
		);
	}
	return (
		<div className="flex w-full flex-col gap-6">
			<SubPageHeader
				back={back}
				list="Backups"
				title={volumeBackupId ? "Edit volume backup" : "New volume backup"}
			/>
			<VolumeBackupForm
				id={service.id}
				volumeBackupId={volumeBackupId}
				type={service.kind as VolumeBackupServiceType}
				backHref={back}
			/>
		</div>
	);
}
