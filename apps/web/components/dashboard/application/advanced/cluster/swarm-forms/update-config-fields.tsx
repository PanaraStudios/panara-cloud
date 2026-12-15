"use client";

import type { Control } from "react-hook-form";
import { ChoiceField, FieldRow, TextField } from "@/components/ui-kit/form";
import {
	ROLLBACK_FAILURE_ACTIONS,
	UPDATE_FAILURE_ACTIONS,
	UPDATE_ORDERS,
	type UpdateConfigValues,
} from "@/lib/swarm-settings-form";

/** The fields update config and rollback config share; `noun` is what the
    section replaces tasks for ("update", "rollback"). */
export function UpdateConfigFields({
	control,
	noun,
}: {
	control: Control<UpdateConfigValues>;
	noun: "update" | "rollback";
}) {
	return (
		<>
			<FieldRow>
				<TextField
					control={control}
					name="parallelism"
					label="Parallelism"
					inputMode="numeric"
					hint={`Tasks changed at once during ${noun === "update" ? "an update" : "a rollback"}; 0 changes them all.`}
				/>
				<TextField
					control={control}
					name="delay"
					label="Delay (seconds)"
					optional
					inputMode="decimal"
					hint="Wait between one batch of tasks and the next."
				/>
			</FieldRow>
			<ChoiceField
				control={control}
				name="order"
				label="Order"
				options={UPDATE_ORDERS}
				hint={(order) =>
					order === "stop-first"
						? "The old task stops before the new one starts."
						: order === "start-first"
							? "The new task starts before the old one stops, so the service stays up."
							: "Whether a task stops before or after its replacement starts."
				}
			/>
			<ChoiceField
				control={control}
				name="failureAction"
				label="Failure action"
				optional
				options={
					noun === "update" ? UPDATE_FAILURE_ACTIONS : ROLLBACK_FAILURE_ACTIONS
				}
				hint={`What Docker does when a task fails during the ${noun}.`}
			/>
			<FieldRow>
				<TextField
					control={control}
					name="monitor"
					label="Monitor (seconds)"
					optional
					inputMode="decimal"
					hint={`How long a task is watched for failure after the ${noun}.`}
				/>
				<TextField
					control={control}
					name="maxFailureRatio"
					label="Max failure ratio"
					optional
					inputMode="decimal"
					hint="The share of failed tasks tolerated, from 0 to 1."
				/>
			</FieldRow>
		</>
	);
}
