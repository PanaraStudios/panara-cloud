"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm, useWatch } from "react-hook-form";
import { ChoiceField, TextField } from "@/components/ui-kit/form";
import {
	isSwarmSettingSet,
	MODE_TYPES,
	type ModeValues,
	modeInput,
	modeSchema,
	modeValues,
} from "@/lib/swarm-settings-form";
import {
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = modeValues(null);

export const ModeForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = modeValues(data?.modeSwarm);
	const form = useForm<ModeValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(modeSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "mode",
		form,
		update,
		patch: (values) => ({ modeSwarm: modeInput(values) }),
	});
	const type = useWatch({ control: form.control, name: "type" });
	return (
		<SwarmSection
			section="mode"
			form={form}
			isSet={isSwarmSettingSet(data?.modeSwarm)}
			empty={EMPTY}
			save={save}
		>
			<ChoiceField
				control={form.control}
				name="type"
				label="Mode"
				optional
				options={MODE_TYPES}
				hint={(value) =>
					value === "Global"
						? "One task on every node of the cluster."
						: value === "Replicated"
							? "The number of tasks below, spread over the nodes."
							: "Replicated or global."
				}
			/>
			{type === "Replicated" ? (
				<TextField
					control={form.control}
					name="replicas"
					label="Replicas"
					optional
					inputMode="numeric"
					hint="Replaces the replicas set under Replicas."
				/>
			) : null}
		</SwarmSection>
	);
};
