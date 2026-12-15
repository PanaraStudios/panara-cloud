"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Control, useForm, useWatch } from "react-hook-form";
import { ComposeServiceField } from "@/components/forms/compose-service-field";
import { ScheduleField } from "@/components/forms/schedule-field";
import { CheckIcon, ChevronDownIcon, ClockIcon } from "@/components/glyphs";
import { CodeEditor } from "@/components/shared/code-editor";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Form, FormControl } from "@/components/ui/form";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SegmentedToggle } from "@/components/ui/segmented-toggle";
import {
	FieldBlock,
	FormBar,
	FormBody,
	FormGroup,
	FormSkeleton,
	SelectField,
	SwitchField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import {
	hostScheduleType,
	isHostSchedule,
	type ScheduleFormValues,
	type ScheduleType,
	SHELLS,
	scheduleDefaults,
	scheduleFields,
	scheduleSchema,
	scheduleTarget,
	scheduleValues,
} from "@/lib/schedule-form";
import { cn } from "@/lib/utils";
import { TIMEZONES } from "./timezones";
import { useComposeServices } from "./use-compose-services";

type ScheduleFormProps = {
	/** The service, server or "panel" the schedule runs on. */
	id?: string;
	scheduleId?: string;
	scheduleType: ScheduleType;
	/** Where Cancel and a save go back to. */
	backHref: string;
	/** A new host schedule whose host is chosen in the form ("Runs on"):
	    the hosts the member may use, the one it starts on, whether the one
	    asked for wasn't among them, and a call when the choice changes. */
	hostPicker?: HostPicker;
};

type HostPicker = {
	options: readonly { value: string; label: string }[];
	initial: string;
	unknown: boolean;
	empty?: React.ReactNode;
	onChange: (host: string) => void;
};

/** Create or edit a scheduled command: one that runs inside a service's
    container, or a script that runs as root on a host. */
export function ScheduleForm(props: ScheduleFormProps) {
	const row = useQuery(
		api.platform.schedules.get,
		props.scheduleId
			? { scheduleId: props.scheduleId as Id<"schedules"> }
			: "skip",
	);
	const stored = useMemo(() => (row ? scheduleValues(row) : null), [row]);
	if (props.scheduleId && row === undefined) return <FormSkeleton groups={3} />;
	if (props.scheduleId && row === null) {
		return (
			<NotFoundState
				icon={ClockIcon}
				noun="schedule"
				backHref={props.backHref}
				backLabel="Back to schedules"
			/>
		);
	}
	return <ScheduleFields {...props} stored={stored} />;
}

const FORM_ID = "schedule-form";

function ScheduleFields({
	id: givenId,
	scheduleId,
	scheduleType: givenType,
	backHref,
	stored,
	hostPicker,
}: ScheduleFormProps & { stored: ScheduleFormValues | null }) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !scheduleId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<ScheduleFormValues>({
		defaultValues: stored ?? {
			...scheduleDefaults(),
			host: hostPicker?.initial ?? "",
		},
		resolver: standardSchemaResolver(scheduleSchema(givenType, !!hostPicker)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	// Where it runs: the host chosen in the form, else the one given.
	const pickedHost = useWatch({ control: form.control, name: "host" });
	const id = hostPicker ? pickedHost : givenId;
	const scheduleType = hostPicker ? hostScheduleType(pickedHost) : givenType;
	const host = isHostSchedule(scheduleType);

	// A host asked for in the address that isn't offered: the field is
	// empty and says why, rather than a dead end.
	const unknownHost = !!hostPicker?.unknown;
	useEffect(() => {
		if (unknownHost)
			form.setError("host", {
				type: "manual",
				message:
					"That host isn't one you can schedule on. Choose where the script runs.",
			});
	}, [unknownHost, form]);

	// A live update of the saved schedule is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const [cacheType, setCacheType] = useState<"cache" | "fetch">("cache");
	const services = useComposeServices(
		id,
		cacheType,
		scheduleType === "compose",
	);

	const createSchedule = useMutation(api.platform.schedules.create);
	const updateSchedule = useMutation(api.platform.schedules.update);

	const save = useFormSave<ScheduleFormValues>({
		save: async (values) => {
			if (!id && !scheduleId) return;
			const type = hostPicker ? hostScheduleType(values.host) : scheduleType;
			const fields = scheduleFields(values, type);
			if (scheduleId) {
				await updateSchedule({
					scheduleId: scheduleId as Id<"schedules">,
					...fields,
					...(scheduleType === "compose"
						? { serviceName: values.serviceName }
						: {}),
				});
			} else {
				const target = scheduleTarget(
					type,
					(hostPicker ? values.host : id) || "",
					values,
				);
				await createSchedule({
					organizationId: active.id,
					target:
						target.kind === "server"
							? { ...target, serverId: target.serverId as Id<"servers"> }
							: target,
					...fields,
				});
			}
		},
		success: creating ? "Schedule created" : "Schedule saved",
		failure: creating
			? "Couldn't create the schedule"
			: "Couldn't save the schedule",
		onSaved: () => router.push(backHref),
	});

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit)}
			>
				<FormBody>
					<FormGroup
						title="Task"
						description={
							hostPicker
								? "Where it runs, and what it is called in lists and run logs."
								: "What the schedule is called in lists and run logs."
						}
					>
						{hostPicker ? (
							<SelectField
								control={form.control}
								name="host"
								label="Runs on"
								names="server"
								placeholder="Choose a host"
								options={hostPicker.options}
								hint={
									hostPicker.options.length === 0
										? hostPicker.empty
										: "The script runs as root on this machine."
								}
								onChange={(next) => {
									form.clearErrors("host");
									hostPicker.onChange(next);
								}}
							/>
						) : null}
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Daily database backup"
							autoFocus={focusFirst}
						/>
						<TextField
							control={form.control}
							name="description"
							label="Description"
							optional
							placeholder="Backs up the database every day at midnight"
						/>
					</FormGroup>

					{host ? (
						<FormGroup
							title="What it runs"
							description="A script that runs as root on the host."
						>
							<FieldBlock control={form.control} name="script" label="Script">
								{(field) => (
									<CodeEditor
										language="shell"
										placeholder={`# This is a comment
echo "Hello, world!"
`}
										className="h-96 font-mono"
										value={field.value}
										onChange={field.onChange}
										onBlur={field.onBlur}
									/>
								)}
							</FieldBlock>
						</FormGroup>
					) : (
						<FormGroup
							title="What it runs"
							description={
								scheduleType === "compose"
									? "Runs inside the chosen service's container."
									: "Runs inside the service's container."
							}
						>
							{scheduleType === "compose" ? (
								<ComposeServiceField
									control={form.control}
									name="serviceName"
									services={services.data}
									loading={services.isFetching}
									error={services.error?.message ?? null}
									onLoad={(from) => {
										if (from === cacheType) services.refetch();
										else setCacheType(from);
									}}
								/>
							) : null}
							<FieldBlock
								control={form.control}
								name="shellType"
								label="Shell"
								wrapControl={false}
							>
								{(field) => (
									<SegmentedToggle
										aria-label="Shell"
										items={SHELLS}
										value={field.value}
										onValueChange={field.onChange}
									/>
								)}
							</FieldBlock>
							<TextField
								control={form.control}
								name="command"
								label="Command"
								placeholder="npm run backup"
								mono
							/>
						</FormGroup>
					)}

					<FormGroup
						title="When"
						description="Each run's output is kept in its log."
					>
						<ScheduleField control={form.control} name="cronExpression" />
						<TimezoneField control={form.control} />
						<SwitchField
							control={form.control}
							name="enabled"
							label="Enabled"
							hint="Turned off, the schedule is kept but doesn't run."
						/>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add schedule" : "Save"}
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}

/** The timezone the cron expression is read in: a searchable list, UTC
    while none is chosen. */
function TimezoneField({ control }: { control: Control<ScheduleFormValues> }) {
	const [open, setOpen] = useState(false);
	const value = useWatch({ control, name: "timezone" });
	return (
		<FieldBlock
			control={control}
			name="timezone"
			label="Timezone"
			optional
			wrapControl={false}
			hint={value ? undefined : "Read in UTC while none is chosen."}
		>
			{(field) => (
				<Popover open={open} onOpenChange={setOpen}>
					<PopoverTrigger render={<FormControl />}>
						<Button
							ref={field.ref}
							type="button"
							variant="outline"
							autoIcon={false}
							className={cn(
								"w-full justify-between font-normal",
								!field.value && "text-muted-foreground",
							)}
						>
							{field.value || "UTC"}
							<ChevronDownIcon className="ml-2 shrink-0 text-muted-foreground" />
						</Button>
					</PopoverTrigger>
					<PopoverContent
						className="w-[var(--anchor-width)] min-w-72 p-0"
						align="start"
					>
						<Command>
							<CommandInput placeholder="Search timezones" className="h-9" />
							<CommandList>
								<CommandEmpty>No timezone found.</CommandEmpty>
								<ScrollArea className="h-72">
									{Object.entries(TIMEZONES).map(([region, zones]) => (
										<CommandGroup key={region} heading={region}>
											{zones.map((tz) => (
												<CommandItem
													key={tz.value}
													value={`${region} ${tz.label} ${tz.value}`}
													onSelect={() => {
														field.onChange(tz.value);
														setOpen(false);
													}}
												>
													{tz.value}
													<CheckIcon
														className={cn(
															"ml-auto size-4",
															field.value === tz.value
																? "opacity-100"
																: "opacity-0",
														)}
													/>
												</CommandItem>
											))}
										</CommandGroup>
									))}
								</ScrollArea>
							</CommandList>
						</Command>
					</PopoverContent>
				</Popover>
			)}
		</FieldBlock>
	);
}
