"use client";

import { MountForm } from "@/components/dashboard/application/advanced/volumes/mount-form";
import { ScheduleForm } from "@/components/dashboard/application/schedules/handle-schedules";
import { VolumeBackupForm } from "@/components/dashboard/application/volume-backups/handle-volume-backups";
import { DomainForm } from "@/components/forms/domain-form";
import { serviceSettingsUrl } from "@/lib/navigation";
import { SubPageHeader } from "./sections/kit";
import { useServiceRef } from "./use-service-ref";

type Kind = "domains" | "volumes" | "schedules" | "volume-backups";

const FORM_PATTERN = new Set<Kind>(["volumes", "schedules", "volume-backups"]);

const NOUNS: Record<Kind, string> = {
	domains: "domain",
	volumes: "mount",
	schedules: "schedule",
	"volume-backups": "volume backup",
};

/** Create or edit one row of a settings list as its own page
    (`settings/domains/new`, `settings/volumes/[mountId]`, …). */
export function SettingsSubPage({
	list,
	itemId,
}: {
	list: Kind;
	itemId?: string;
}) {
	const ref = useServiceRef();
	if (!ref) return null;
	const back = serviceSettingsUrl(ref, list);
	const noun = NOUNS[list];
	// Lists moved to the form pattern say "New …"; the others still "Add …".
	const title = itemId
		? `Edit ${noun}`
		: `${FORM_PATTERN.has(list) ? "New" : "Add"} ${noun}`;
	const listTitle =
		list.charAt(0).toUpperCase() + list.slice(1).replace("-", " ");

	let form: React.ReactNode = null;
	if (list === "domains") {
		form = (
			<DomainForm
				id={ref.id}
				type={ref.kind as "application" | "compose"}
				domainId={itemId}
				backHref={back}
			/>
		);
	} else if (list === "schedules") {
		form = (
			<ScheduleForm
				id={ref.id}
				scheduleId={itemId}
				scheduleType={ref.kind as "application" | "compose"}
				backHref={back}
			/>
		);
	} else if (list === "volume-backups") {
		form = (
			<VolumeBackupForm
				id={ref.id}
				volumeBackupId={itemId}
				type={ref.kind as "application" | "compose"}
				backHref={back}
			/>
		);
	} else {
		form = <MountForm mountId={itemId} backHref={back} />;
	}

	return (
		<div className="flex w-full flex-col gap-6 pb-16">
			<SubPageHeader back={back} list={listTitle} title={title} />
			{form}
		</div>
	);
}
