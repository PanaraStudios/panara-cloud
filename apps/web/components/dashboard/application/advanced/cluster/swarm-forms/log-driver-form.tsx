"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { SAFE_LOG_DRIVER_NAMES } from "@panara-cloud/backend/dockerSwarm";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { FormControl } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { FieldBlock, useFormSave } from "@/components/ui-kit/form";
import {
	isSwarmSettingSet,
	LOG_DRIVERS,
	type LogDriverValues,
	logDriverInput,
	logDriverSchema,
	logDriverValues,
} from "@/lib/swarm-settings-form";
import {
	PairRows,
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
} from "./kit";

const EMPTY = logDriverValues(null);

export const LogDriverForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	// A member the panel doesn't trust gets the drivers that stay on the node.
	const limited = data?.logDriversLimited !== false;
	const storedDriver = data?.logDriverSwarm;
	const stored = logDriverValues(storedDriver);
	const schema = useMemo(() => logDriverSchema(limited), [limited]);
	const form = useForm<LogDriverValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(schema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "log-driver",
		form,
		update,
		patch: (values) => ({ logDriverSwarm: logDriverInput(values) }),
	});
	// Clear removes the saved driver at once, as it always has.
	const clear = useFormSave<null>({
		save: async () => {
			await update({ logDriverSwarm: null });
			form.reset(EMPTY);
		},
		success: () => ({
			title: "Log driver cleared",
			description: "Docker's default applies on the next deploy.",
		}),
		failure: "Couldn't clear the log driver",
	});
	return (
		<SwarmSection
			section="log-driver"
			form={form}
			isSet={isSwarmSettingSet(storedDriver)}
			empty={EMPTY}
			save={save}
			clearNow={{
				run: () => void clear.submit(null),
				busy: clear.saving,
				error: clear.error,
			}}
		>
			<FieldBlock
				control={form.control}
				name="name"
				label="Driver"
				optional
				wrapControl={false}
				hint={
					<>
						{limited
							? "json-file, local and none are available here."
							: "Leave it empty to use the Docker daemon's log driver. Clearing it removes the driver from the service on the next deploy."}{" "}
						json-file with max-size and max-file rotates logs so they don't fill
						the disk.
					</>
				}
			>
				{(field) => (
					<div className="flex min-w-0 flex-col gap-2">
						<FormControl>
							<Input
								{...field}
								value={field.value ?? ""}
								placeholder="json-file"
								autoComplete="off"
								spellCheck={false}
								className="font-mono text-[13px] md:text-[13px]"
							/>
						</FormControl>
						<div className="flex flex-wrap gap-1">
							{(limited ? SAFE_LOG_DRIVER_NAMES : LOG_DRIVERS).map((driver) => (
								<Button
									key={driver}
									type="button"
									variant={field.value === driver ? "outline" : "ghost"}
									size="xs"
									autoIcon={false}
									aria-pressed={field.value === driver}
									onClick={() => field.onChange(driver)}
								>
									{driver}
								</Button>
							))}
						</div>
					</div>
				)}
			</FieldBlock>
			<PairRows
				control={form.control}
				name="options"
				label="Options"
				rowLabel="Option"
				placeholders={["max-size", "10m"]}
				optional
				mono
				hint="One key and value per row, for example max-size and 10m."
				addLabel="Add option"
			/>
		</SwarmSection>
	);
};
