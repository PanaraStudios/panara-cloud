"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { type Control, useFieldArray, useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { FieldRow, TextField } from "@/components/ui-kit/form";
import {
	isSwarmSettingSet,
	type NetworkValues,
	networkInput,
	networkSchema,
	networkValues,
} from "@/lib/swarm-settings-form";
import {
	PairRows,
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = networkValues(null);

function NetworkBlock({
	control,
	index,
	onRemove,
}: {
	control: Control<NetworkValues>;
	index: number;
	onRemove: () => void;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				<p className="font-medium text-sm">Network {index + 1}</p>
				<Button type="button" variant="ghost" size="sm" onClick={onRemove}>
					Remove network
				</Button>
			</div>
			<FieldRow>
				<TextField
					control={control}
					name={`networks.${index}.target`}
					label="Network name"
					mono
					placeholder="my-network"
					hint="The network to attach to."
				/>
				<TextField
					control={control}
					name={`networks.${index}.aliases`}
					label="Aliases"
					optional
					mono
					placeholder="api, web"
					hint="Other names for the service on this network, separated by commas."
				/>
			</FieldRow>
			<PairRows
				control={control}
				name={`networks.${index}.driverOpts`}
				label="Driver options"
				rowLabel="Driver option"
				placeholders={["com.docker.network.driver.mtu", "1500"]}
				optional
				mono
				hint="Such as com.docker.network.driver.mtu or com.docker.network.driver.host_binding."
				addLabel="Add driver option"
			/>
		</div>
	);
}

export const NetworkForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const stored = networkValues(data?.networkSwarm);
	const form = useForm<NetworkValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(networkSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "networks",
	});
	const save = useSwarmSave({
		section: "network",
		form,
		update,
		patch: (values) => ({ networkSwarm: networkInput(values) }),
	});
	return (
		<SwarmSection
			section="network"
			form={form}
			isSet={isSwarmSettingSet(data?.networkSwarm)}
			empty={EMPTY}
			save={save}
		>
			{fields.map((network, index) => (
				<NetworkBlock
					key={network.id}
					control={form.control}
					index={index}
					onRemove={() => remove(index)}
				/>
			))}
			<Button
				type="button"
				variant="outline"
				className="w-fit"
				onClick={() => append({ target: "", aliases: "", driverOpts: [] })}
			>
				Add network
			</Button>
		</SwarmSection>
	);
};
