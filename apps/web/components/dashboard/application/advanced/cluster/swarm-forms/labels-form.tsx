"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import {
	isSwarmSettingSet,
	type LabelsValues,
	labelsInput,
	labelsSchema,
	labelsValues,
} from "@/lib/swarm-settings-form";
import {
	PairRows,
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = labelsValues(null);

export const LabelsForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = labelsValues(data?.labelsSwarm);
	const form = useForm<LabelsValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(labelsSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "labels",
		form,
		update,
		patch: (values) => ({ labelsSwarm: labelsInput(values) }),
	});
	return (
		<SwarmSection
			section="labels"
			form={form}
			isSet={isSwarmSettingSet(data?.labelsSwarm)}
			empty={EMPTY}
			save={save}
		>
			<PairRows
				control={form.control}
				name="labels"
				label="Key and value"
				rowLabel="Label"
				placeholders={["com.example.app.name", "my-app"]}
				optional
				mono
				hint="One key and value per row."
				addLabel="Add label"
			/>
		</SwarmSection>
	);
};
