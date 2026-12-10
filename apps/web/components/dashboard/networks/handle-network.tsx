"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useMutation } from "convex/react";
import { useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { networkDriverIcon } from "@/components/icons/server-icons";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	ChoiceField,
	FieldRow,
	FormBar,
	FormBody,
	FormDisclosure,
	FormGroup,
	SwitchField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	NETWORK_DRIVERS,
	type NetworkFormValues,
	networkDefaults,
	networkInput,
	networkSchema,
	usesIpam,
} from "@/lib/network-form";
import { useOrganization } from "@/lib/organization";
import { asServerId } from "./use-networks";

const DRIVERS = NETWORK_DRIVERS.map((driver) => ({
	value: driver,
	label: driver === "bridge" ? "Bridge" : "Overlay",
	icon: networkDriverIcon(driver),
}));

const FORM_ID = "network-form";

/** A new Docker network on a server. Networks can't be changed once they
    exist, so the form only creates them. */
export function NetworkCreateForm({
	serverId,
	backHref,
	onCreated,
}: {
	serverId?: string;
	/** Where Cancel goes. */
	backHref: string;
	onCreated: () => void;
}) {
	const { active } = useOrganization();
	const create = useMutation(api.infra.networks.create);
	const focusFirst = useFirstFieldFocus(true);
	const form = useForm<NetworkFormValues>({
		defaultValues: networkDefaults,
		resolver: standardSchemaResolver(networkSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const entries = useFieldArray({ control: form.control, name: "ipamConfig" });
	const [ipamDriver, ipamConfig] = useWatch({
		control: form.control,
		name: ["ipamDriver", "ipamConfig"],
	});
	const [ipamOpen, setIpamOpen] = useState(false);
	const ipamHasError = !!form.formState.errors.ipamConfig;
	const save = useFormSave<NetworkFormValues>({
		save: async (values) => {
			await create({
				organizationId: active.id,
				serverId: asServerId(serverId),
				...networkInput(values),
			});
			form.reset(networkDefaults);
		},
		success: "Network created",
		failure: "Couldn't create the network",
		onSaved: onCreated,
	});

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				className="max-sm:[&_button[data-slot=button]]:min-h-9 max-sm:[&_[role=switch]]:after:-inset-y-2.5"
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit, (errors) => {
					if (errors.ipamConfig) setIpamOpen(true);
				})}
			>
				<FormBody>
					<FormGroup
						title="Network"
						description="Bridge connects containers on one server; overlay spans the nodes of a Swarm."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							mono
							autoFocus={focusFirst}
							placeholder="my-network"
						/>
						<ChoiceField
							control={form.control}
							name="driver"
							label="Driver"
							options={DRIVERS}
						/>
						<TextField
							control={form.control}
							name="mtu"
							label="MTU"
							optional
							inputMode="numeric"
							placeholder="1500"
							hint="The largest packet in bytes. Empty uses Docker's default."
						/>
					</FormGroup>
					<FormGroup
						title="Options"
						description="How containers on this network reach each other and the outside."
					>
						<SwitchField
							control={form.control}
							name="internal"
							label="Internal"
							hint="Containers on this network can't reach outside networks."
						/>
						<SwitchField
							control={form.control}
							name="attachable"
							label="Attachable"
							hint="Standalone containers can join it too. For overlay networks."
						/>
						<SwitchField
							control={form.control}
							name="enableIPv4"
							label="IPv4"
							hint="Gives containers IPv4 addresses."
						/>
						<SwitchField
							control={form.control}
							name="enableIPv6"
							label="IPv6"
							hint="Gives containers IPv6 addresses."
						/>
					</FormGroup>
					<FormDisclosure
						title="Address management"
						summary="IPAM driver, subnets, ranges and gateways. Empty lets Docker pick a subnet."
						open={
							ipamOpen || ipamHasError || usesIpam({ ipamDriver, ipamConfig })
						}
						onOpenChange={setIpamOpen}
					>
						<TextField
							control={form.control}
							name="ipamDriver"
							label="IPAM driver"
							optional
							mono
							placeholder="default"
						/>
						{entries.fields.map((entry, index) => (
							<div key={entry.id} className="flex min-w-0 flex-col gap-3">
								<div className="flex items-center justify-between gap-2">
									<p className="font-medium text-sm">Subnet {index + 1}</p>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onClick={() => entries.remove(index)}
									>
										Remove
									</Button>
								</div>
								<TextField
									control={form.control}
									name={`ipamConfig.${index}.subnet`}
									label="Subnet"
									mono
									placeholder="172.20.0.0/16"
								/>
								<FieldRow>
									<TextField
										control={form.control}
										name={`ipamConfig.${index}.ipRange`}
										label="IP range"
										optional
										mono
										placeholder="172.20.10.0/24"
									/>
									<TextField
										control={form.control}
										name={`ipamConfig.${index}.gateway`}
										label="Gateway"
										optional
										mono
										placeholder="172.20.0.1"
									/>
								</FieldRow>
							</div>
						))}
						<Button
							type="button"
							variant="outline"
							className="w-fit"
							onClick={() =>
								entries.append({ subnet: "", ipRange: "", gateway: "" })
							}
						>
							Add subnet
						</Button>
					</FormDisclosure>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating
					submitLabel="Create network"
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
