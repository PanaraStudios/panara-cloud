"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import { ChoiceField, FieldRow, TextField } from "@/components/ui-kit/form";
import {
	isSwarmSettingSet,
	RESTART_CONDITIONS,
	type RestartPolicyValues,
	restartPolicyInput,
	restartPolicySchema,
	restartPolicyValues,
} from "@/lib/swarm-settings-form";
import {
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = restartPolicyValues(null);

export const RestartPolicyForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = restartPolicyValues(data?.restartPolicySwarm);
	const form = useForm<RestartPolicyValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(restartPolicySchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "restart-policy",
		form,
		update,
		patch: (values) => ({ restartPolicySwarm: restartPolicyInput(values) }),
	});
	return (
		<SwarmSection
			section="restart-policy"
			form={form}
			isSet={isSwarmSettingSet(data?.restartPolicySwarm)}
			empty={EMPTY}
			save={save}
		>
			<ChoiceField
				control={form.control}
				name="condition"
				label="Condition"
				optional
				options={RESTART_CONDITIONS}
				hint="When Docker restarts the container."
			/>
			<FieldRow>
				<TextField
					control={form.control}
					name="delay"
					label="Delay (seconds)"
					optional
					inputMode="decimal"
					hint="Wait between restart attempts."
				/>
				<TextField
					control={form.control}
					name="maxAttempts"
					label="Max attempts"
					optional
					inputMode="numeric"
					hint="Restarts tried before Docker gives up."
				/>
			</FieldRow>
			<TextField
				control={form.control}
				name="window"
				label="Window (seconds)"
				optional
				inputMode="decimal"
				hint="How long a restart must run to count as a success."
			/>
		</SwarmSection>
	);
};
