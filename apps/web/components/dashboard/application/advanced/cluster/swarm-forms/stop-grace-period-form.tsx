"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import { TextField } from "@/components/ui-kit/form";
import {
	isSwarmSettingSet,
	type StopGracePeriodValues,
	stopGracePeriodInput,
	stopGracePeriodSchema,
	stopGracePeriodValues,
} from "@/lib/swarm-settings-form";
import {
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = stopGracePeriodValues(null);

export const StopGracePeriodForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const storedPeriod =
		data && "stopGracePeriodSwarm" in data ? data.stopGracePeriodSwarm : null;
	const stored = stopGracePeriodValues(storedPeriod);
	const form = useForm<StopGracePeriodValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(stopGracePeriodSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "stop-grace-period",
		form,
		update,
		patch: (values) => ({
			stopGracePeriodSwarm: stopGracePeriodInput(values),
		}),
	});
	return (
		<SwarmSection
			section="stop-grace-period"
			form={form}
			isSet={isSwarmSettingSet(storedPeriod)}
			empty={EMPTY}
			save={save}
		>
			<TextField
				control={form.control}
				name="seconds"
				label="Stop grace period (seconds)"
				optional
				inputMode="decimal"
				placeholder="10"
				hint="Time a container gets to shut down cleanly before it is killed, such as 30 or 120."
			/>
		</SwarmSection>
	);
};
