"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import { TextField } from "@/components/ui-kit/form";
import {
	isSwarmSettingSet,
	type PlacementValues,
	placementInput,
	placementSchema,
	placementValues,
} from "@/lib/swarm-settings-form";
import {
	PairRows,
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
	ValueRows,
} from "./kit";

const EMPTY = placementValues(null);

export const PlacementForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = placementValues(data?.placementSwarm);
	const form = useForm<PlacementValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(placementSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "placement",
		form,
		update,
		patch: (values) => ({ placementSwarm: placementInput(values) }),
	});
	return (
		<SwarmSection
			section="placement"
			form={form}
			isSet={isSwarmSettingSet(data?.placementSwarm)}
			empty={EMPTY}
			save={save}
		>
			<p className="text-[13px] text-warning leading-snug">
				Placement changes can make logs, monitoring and backups unavailable.
			</p>
			<ValueRows
				control={form.control}
				name="constraints"
				label="Constraints"
				rowLabel="Constraint"
				optional
				mono
				placeholder={() => "node.role==manager"}
				hint="Nodes a task may run on, such as node.role==manager."
				addLabel="Add constraint"
			/>
			<ValueRows
				control={form.control}
				name="preferences"
				label="Preferences"
				rowLabel="Preference"
				optional
				mono
				placeholder={() => "node.labels.region"}
				hint="Spread the tasks evenly over the values of a node label, such as node.labels.region."
				addLabel="Add preference"
			/>
			<TextField
				control={form.control}
				name="maxReplicas"
				label="Max replicas per node"
				optional
				inputMode="numeric"
				hint="The most tasks of this service one node runs."
			/>
			<PairRows
				control={form.control}
				name="platforms"
				label="Platforms"
				rowLabel="Platform"
				keys={["architecture", "os"]}
				names={["architecture", "OS"]}
				placeholders={["amd64", "linux"]}
				optional
				mono
				hint="Architecture and OS a node must have to run a task."
				addLabel="Add platform"
			/>
		</SwarmSection>
	);
};
