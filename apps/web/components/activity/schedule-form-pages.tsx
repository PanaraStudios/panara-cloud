"use client";

import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useQuery } from "convex/react";
import { useState } from "react";
import { ScheduleForm } from "@/components/dashboard/application/schedules/handle-schedules";
import { ClockIcon } from "@/components/glyphs";
import { FormPageHeader, FormSkeleton } from "@/components/ui-kit/form";
import {
	AccessDeniedState,
	NotFoundState,
} from "@/components/ui-kit/primitives";
import { useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { useSearchParams } from "@/lib/router";
import Link from "@/lib/router/link";
import { initialScheduleHost } from "@/lib/schedule-form";
import {
	PANEL_HOST,
	scheduleFormId,
	scheduleFormType,
} from "./schedule-helpers";
import { useScheduleHosts } from "./schedules-view";

const LIST = "/activity/schedules";

/** `/activity/schedules/new[?host=<server id | panel>]`: a script that runs
    as root on a host. The host is the form's first field, starting on the
    one asked for (else the panel host); only hosts the member may schedule
    on are offered. */
export function NewHostSchedulePage() {
	const requested = useSearchParams().get("host");
	const { canManage } = useOrganization();
	const hosts = useScheduleHosts();
	const [chosen, setChosen] = useState<string | null>(null);
	if (!canManage) return <AccessDeniedState what="schedules" />;
	const initial = hosts
		? initialScheduleHost(
				requested,
				hosts.map((host) => host.id),
			)
		: null;
	const current = chosen ?? initial?.host ?? "";
	const picked = hosts?.find((host) => host.id === current);
	const where = picked
		? picked.type === "panel"
			? `the ${PANEL_HOST}`
			: picked.name
		: "a host";
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="Schedules"
				title={picked ? `New schedule on ${picked.name}` : "New host schedule"}
				description={`A script that runs as root on ${where} on a cron schedule.`}
			/>
			{hosts === undefined || initial === null ? (
				<FormSkeleton groups={3} />
			) : (
				<ScheduleForm
					scheduleType={initial.host === "panel" ? "panel" : "server"}
					backHref={LIST}
					hostPicker={{
						options: hosts.map((host) => ({
							value: host.id,
							label: host.name,
						})),
						initial: initial.host,
						unknown: initial.unknown,
						empty: (
							<>
								No server you can schedule on yet.{" "}
								<Link
									href="/servers/new"
									className="font-medium text-link underline-offset-4 hover:underline"
								>
									Add server
								</Link>
							</>
						),
						onChange: setChosen,
					}}
				/>
			)}
		</div>
	);
}

/** `/activity/schedules/<id>/edit`: any schedule, from its runs page. */
export function EditSchedulePage({ scheduleId }: { scheduleId: string }) {
	const permissions = usePermissions();
	const schedule = useQuery(api.platform.schedules.get, {
		scheduleId: scheduleId as Id<"schedules">,
	});
	const back = `/activity/schedules/${scheduleId}`;
	const header = (
		<FormPageHeader
			backHref={schedule ? back : LIST}
			backLabel={schedule?.name ?? "Schedules"}
			title="Edit schedule"
		/>
	);
	if (!permissions.schedule.update)
		return (
			<AccessDeniedState
				what="schedules"
				backHref={back}
				backLabel="Back to the schedule"
			/>
		);
	if (schedule === undefined)
		return (
			<div className="flex w-full flex-col gap-6">
				{header}
				<FormSkeleton groups={3} />
			</div>
		);
	if (schedule === null)
		return (
			<NotFoundState
				icon={ClockIcon}
				noun="schedule"
				backHref={LIST}
				backLabel="Back to schedules"
			/>
		);
	return (
		<div className="flex w-full flex-col gap-6">
			{header}
			<ScheduleForm
				id={scheduleFormId(schedule)}
				scheduleId={scheduleId}
				scheduleType={scheduleFormType(schedule)}
				backHref={back}
			/>
		</div>
	);
}
