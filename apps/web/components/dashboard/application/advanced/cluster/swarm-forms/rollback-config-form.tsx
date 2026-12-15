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

export const RollbackConfigForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = updateConfigValues(data?.rollbackConfigSwarm);
	const form = useForm<UpdateConfigValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(updateConfigSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "rollback-config",
		form,
		update,
		patch: (values) => ({ rollbackConfigSwarm: updateConfigInput(values) }),
	});
	return (
		<SwarmSection
			section="rollback-config"
			form={form}
			isSet={isSwarmSettingSet(data?.rollbackConfigSwarm)}
			empty={EMPTY}
			save={save}
		>
			<UpdateConfigFields control={form.control} noun="rollback" />
		</SwarmSection>
	);
};
