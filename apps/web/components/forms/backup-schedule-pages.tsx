"use client";

import { RestoreBackupForm } from "@/components/dashboard/database/backups/restore-backup";
import {
	type BackupOwner,
	BackupScheduleForm,
} from "@/components/forms/backup-schedule-form";
import { BackupIcon } from "@/components/glyphs";
import { useService } from "@/components/service/service-context";
import { SubPageHeader } from "@/components/service-settings/sections/kit";
import { useServiceRef } from "@/components/service-settings/use-service-ref";
import {
	AccessDeniedState,
	BackLink,
	EmptyState,
} from "@/components/ui-kit/primitives";
import {
	isDatabaseKind,
	type ServiceRef,
	serviceSettingsUrl,
	serviceUrl,
} from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";

const PANEL_BACKUPS = "/settings/backups";
const COMPOSE_BACKUPS = "volume-backups";

/** Where a backup schedule is created (no id) or edited. */
export const backupScheduleUrl = {
	database: (ref: ServiceRef, backupId?: string) =>
		serviceUrl(ref, `backups/${backupId ?? "new"}`),
	compose: (ref: ServiceRef, backupId?: string) =>
		serviceSettingsUrl(ref, `${COMPOSE_BACKUPS}/database/${backupId ?? "new"}`),
	panel: (backupId?: string) => `${PANEL_BACKUPS}/${backupId ?? "new"}`,
};

/** Where a backup is restored from S3 storage. A database service has its
    own restore page (`S/backups/restore`); the panel's own data restores in
    a dialog on its backups page (`RestorePanelBackupDialog`). */
export const backupRestoreUrl = {
	database: (ref: ServiceRef) => serviceUrl(ref, "backups/restore"),
	compose: (ref: ServiceRef) =>
		serviceSettingsUrl(ref, `${COMPOSE_BACKUPS}/database/restore`),
};

const title = (backupId: string | undefined, noun: string) =>
	backupId ? `Edit ${noun}` : `New ${noun}`;

/** `S/backups/new`, `S/backups/<id>`: a database's own schedules. */
export function DatabaseBackupSchedulePage({
	backupId,
}: {
	backupId?: string;
}) {
	const { service } = useService();
	const permissions = usePermissions();
	const back = serviceUrl(service.ref, "backups");
	if (!isDatabaseKind(service.kind) || service.kind === "redis") {
		return (
			<EmptyState
				icon={BackupIcon}
				title="No database backups for this service"
				description="Volume backups in Settings cover services without a database dump."
			/>
		);
	}
	if (!permissions.backup.create) {
		return (
			<AccessDeniedState
				what="backup schedules"
				backHref={back}
				backLabel="Back to backups"
			/>
		);
	}
	const owner: BackupOwner = {
		kind: "database",
		id: service.id,
		databaseType: service.kind,
	};
	return (
		<div className="flex w-full flex-col gap-6">
			<SubPageHeader
				back={back}
				list="Backups"
				title={title(backupId, "backup schedule")}
			/>
			<BackupScheduleForm owner={owner} backupId={backupId} backHref={back} />
		</div>
	);
}

/** `S/settings/volume-backups/database/new`: a database inside a stack. */
export function ComposeBackupSchedulePage({ backupId }: { backupId?: string }) {
	const ref = useServiceRef();
	const permissions = usePermissions();
	if (!ref) return null;
	const back = serviceSettingsUrl(ref, COMPOSE_BACKUPS);
	if (!permissions.backup.create) {
		return (
			<AccessDeniedState
				what="backup schedules"
				backHref={back}
				backLabel="Back to backups"
			/>
		);
	}
	return (
		<div className="flex w-full flex-col gap-6">
			<SubPageHeader
				back={back}
				list="Volume backups"
				title={title(backupId, "database backup")}
			/>
			<BackupScheduleForm
				owner={{ kind: "compose", id: ref.id }}
				backupId={backupId}
				backHref={back}
			/>
		</div>
	);
}

/** `/settings/backups/new`: the panel's own data. Who may open it is the
    Settings guard's call, as for the list. */
export function PanelBackupSchedulePage({ backupId }: { backupId?: string }) {
	return (
		<div className="flex w-full flex-col gap-6">
			<div className="space-y-1">
				<BackLink
					href={PANEL_BACKUPS}
					label="Panel backups"
					onEscape={false}
					className="mb-3"
				/>
				<h1 className="text-h3">{title(backupId, "panel backup")}</h1>
				<p className="text-muted-foreground text-sm">
					Backs up the panel's own data to S3 storage on a schedule.
				</p>
			</div>
			<BackupScheduleForm
				owner={{ kind: "panel" }}
				backupId={backupId}
				backHref={PANEL_BACKUPS}
			/>
		</div>
	);
}

/** `S/settings/volume-backups/database/restore`: a database inside a stack. */
export function ComposeRestorePage() {
	const ref = useServiceRef();
	const permissions = usePermissions();
	if (!ref) return null;
	const back = serviceSettingsUrl(ref, COMPOSE_BACKUPS);
	if (!permissions.backup.restore) {
		return (
			<AccessDeniedState
				what="restores"
				backHref={back}
				backLabel="Back to backups"
			/>
		);
	}
	return (
		<div className="flex w-full flex-col gap-6">
			<SubPageHeader
				back={back}
				list="Volume backups"
				title="Restore a database backup"
			/>
			<RestoreBackupForm composeId={ref.id} backHref={back} />
		</div>
	);
}
