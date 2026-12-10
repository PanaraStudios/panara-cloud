"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import {
	isSwarmSettingSet,
	type UpdateConfigValues,
	updateConfigInput,
	updateConfigSchema,
	updateConfigValues,
} from "@/lib/swarm-settings-form";
import {
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";
import { UpdateConfigFields } from "./update-config-fields";

const EMPTY = updateConfigValues(null);

export const UpdateConfigForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = updateConfigValues(data?.updateConfigSwarm);
	const form = useForm<UpdateConfigValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(updateConfigSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "update-config",
		form,
		update,
		patch: (values) => ({ updateConfigSwarm: updateConfigInput(values) }),
	});
	return (
		<SwarmSection
			section="update-config"
			form={form}
			isSet={isSwarmSettingSet(data?.updateConfigSwarm)}
			empty={EMPTY}
			save={save}
		>
			<UpdateConfigFields control={form.control} noun="update" />
		</SwarmSection>
	);
};
