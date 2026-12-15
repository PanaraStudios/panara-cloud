"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import { ChoiceField } from "@/components/ui-kit/form";
import {
	ENDPOINT_MODES,
	type EndpointSpecValues,
	endpointPortsNote,
	endpointSpecInput,
	endpointSpecSchema,
	endpointSpecValues,
	isSwarmSettingSet,
} from "@/lib/swarm-settings-form";
import {
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = endpointSpecValues(null);

export const EndpointSpecForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = endpointSpecValues(data?.endpointSpecSwarm);
	const form = useForm<EndpointSpecValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(endpointSpecSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "endpoint-spec",
		form,
		update,
		patch: (values) => ({
			endpointSpecSwarm: endpointSpecInput(values, data?.endpointSpecSwarm),
		}),
	});
	const portsNote = endpointPortsNote(data?.endpointSpecSwarm);
	return (
		<SwarmSection
			section="endpoint-spec"
			form={form}
			isSet={isSwarmSettingSet(data?.endpointSpecSwarm)}
			empty={EMPTY}
			save={save}
		>
			<ChoiceField
				control={form.control}
				name="mode"
				label="Endpoint mode"
				optional
				options={ENDPOINT_MODES}
				hint={(mode) =>
					mode === "dnsrr"
						? "The service's name resolves to the address of every task."
						: "The service's name resolves to one virtual IP that balances over its tasks."
				}
			/>
			{portsNote ? (
				<p className="text-[13px] text-muted-foreground leading-snug">
					{portsNote}
				</p>
			) : null}
		</SwarmSection>
	);
};
