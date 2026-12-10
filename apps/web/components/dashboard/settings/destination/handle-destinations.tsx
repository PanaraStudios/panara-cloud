"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useConvex, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	type UseFormReturn,
	useFieldArray,
	useForm,
	useWatch,
} from "react-hook-form";
import { DestinationsIcon } from "@/components/glyphs";
import { BrandIcon, s3Brand } from "@/components/icons/settings-icons";
import { Button } from "@/components/ui/button";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	FieldBlock,
	FieldNote,
	FieldRow,
	FormBar,
	FormBody,
	FormDisclosure,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	TestConnection,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { RemoveIcon } from "@/components/ui-kit/form-icons";
import { NotFoundState } from "@/components/ui-kit/primitives";
import {
	CONNECTION_FIELDS,
	type DestinationFormValues,
	destinationDefaults,
	destinationDraft,
	destinationFields,
	destinationSchema,
	destinationValues,
} from "@/lib/destination-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import { waitForJob } from "../servers/host-jobs";
import { S3_PROVIDERS } from "./constants";

const LIST = "/settings/s3";
const FORM_ID = "destination-form";

// Most of the list has no logo of its own: those keep an empty slot so the
// names stay aligned, instead of thirty identical bucket glyphs. The slot is
// dropped in the field itself, where there is nothing to align with.
function S3ProviderMark({ provider }: { provider: string }) {
	const brand = s3Brand(provider);
	return brand.generic ? (
		<span className="size-4 shrink-0 in-data-[slot=select-trigger]:hidden" />
	) : (
		<BrandIcon brand={brand} />
	);
}

/** Settings › S3 storage › New or Edit destination. */
export function DestinationPage({ destinationId }: { destinationId?: string }) {
	const destination = useQuery(
		api.databases.destinations.get,
		destinationId
			? { destinationId: destinationId as Id<"destinations"> }
			: "skip",
	);
	const stored = useMemo(
		() => (destination ? destinationValues(destination) : null),
		[destination],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="S3 storage"
				title={destinationId ? "Edit S3 destination" : "New S3 destination"}
				description="An S3-compatible bucket for database, volume and panel backups."
			/>
			{destinationId && destination === undefined ? (
				<FormSkeleton groups={2} />
			) : destinationId && destination === null ? (
				<NotFoundState
					icon={DestinationsIcon}
					noun="destination"
					backHref={LIST}
					backLabel="Back to S3 storage"
				/>
			) : (
				<DestinationFields destinationId={destinationId} stored={stored} />
			)}
		</div>
	);
}

function DestinationFields({
	destinationId,
	stored,
}: {
	destinationId?: string;
	stored: DestinationFormValues | null;
}) {
	const router = useRouter();
	const client = useConvex();
	const { active } = useOrganization();
	const creating = !destinationId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<DestinationFormValues>({
		defaultValues: stored ?? destinationDefaults(),
		resolver: standardSchemaResolver(destinationSchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const initial = stored ?? destinationDefaults();
	const [advanced, setAdvanced] = useState(
		() => initial.additionalFlags.length > 0,
	);

	// A live update of the saved destination is taken in only while nothing
	// has been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const createDestination = useAction(api.databases.destinations.create);
	const updateDestination = useAction(api.databases.destinations.update);
	const startTest = useAction(api.databases.destinations.testConnection);

	const save = useFormSave<DestinationFormValues>({
		save: async (values) => {
			const fields = destinationFields(values);
			if (destinationId) {
				await updateDestination({
					destinationId: destinationId as Id<"destinations">,
					...fields,
					secretAccessKey: values.secretAccessKey || undefined,
				});
			} else {
				await createDestination({
					organizationId: active.id,
					...fields,
					secretAccessKey: values.secretAccessKey,
				});
			}
		},
		success: creating ? "Destination added" : "Destination saved",
		failure: creating
			? "Couldn't add the destination"
			: "Couldn't save the destination",
		onSaved: () => router.push(LIST),
	});

	// Runs `rclone ls` through the agent on the values as typed; an empty
	// secret while editing uses the saved one.
	const tested = useWatch({
		control: form.control,
		name: [...CONNECTION_FIELDS],
	});
	const testConnection = async () => {
		const ok = await form.trigger(
			CONNECTION_FIELDS.filter((field) => field !== "region"),
			{ shouldFocus: true },
		);
		if (!ok) return null;
		const values = form.getValues();
		const started = await startTest({
			organizationId: active.id,
			destinationId: destinationId
				? (destinationId as Id<"destinations">)
				: undefined,
			draft: destinationDraft(values),
		});
		const job = await waitForJob(client, started.jobId);
		const result = await client.query(api.databases.destinations.opResult, {
			opId: started.opId,
		});
		if (job.status !== "succeeded" || result?.error) {
			throw new Error(result?.error ?? job.error ?? `Test ${job.status}`);
		}
		return `Connected to bucket ${values.bucket}`;
	};

	// The first error may sit under "Advanced": open it, then focus there.
	const onInvalid = (errors: { additionalFlags?: unknown }) => {
		if (errors.additionalFlags && !advanced) setAdvanced(true);
	};

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit, onInvalid)}
			>
				<FormBody>
					<FormGroup
						title="Bucket"
						description="Where the backups go: the provider, its endpoint and the bucket."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Backups"
							autoFocus={focusFirst}
							hint="How backup schedules list this destination."
						/>
						<FieldBlock
							control={form.control}
							name="provider"
							label="Provider"
							wrapControl={false}
						>
							{(field, state) => (
								<Select
									value={field.value || null}
									onValueChange={(value) => field.onChange(value ?? "")}
								>
									<FormControl>
										<SelectTrigger
											ref={field.ref}
											onBlur={field.onBlur}
											aria-invalid={!!state.error}
											className="w-full"
										>
											<SelectValue placeholder="Choose a provider" />
										</SelectTrigger>
									</FormControl>
									<SelectContent>
										{S3_PROVIDERS.map((provider) => (
											<SelectItem key={provider.key} value={provider.key}>
												<span className="flex min-w-0 items-center gap-2">
													<S3ProviderMark provider={provider.key} />
													<span className="truncate">{provider.name}</span>
												</span>
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							)}
						</FieldBlock>
						<TextField
							control={form.control}
							name="endpoint"
							label="Endpoint"
							placeholder="https://s3.us-east-1.amazonaws.com"
							mono
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="bucket"
								label="Bucket"
								placeholder="panara-cloud-backups"
								mono
							/>
							<TextField
								control={form.control}
								name="region"
								label="Region"
								optional
								placeholder="auto"
								mono
								hint="Empty lets the provider decide."
							/>
						</FieldRow>
					</FormGroup>

					<FormGroup
						title="Access"
						description="The key Panara Cloud signs in to the bucket with."
					>
						<FieldRow>
							<TextField
								control={form.control}
								name="accessKeyId"
								label="Access key ID"
								placeholder="AKIA…"
								mono
							/>
							<TextField
								control={form.control}
								name="secretAccessKey"
								label="Secret access key"
								type="password"
								placeholder={creating ? "" : "Saved"}
								hint={
									creating
										? "Stored encrypted; it is never shown again."
										: "Leave it empty to keep the saved key."
								}
							/>
						</FieldRow>
						<TestConnection run={testConnection} values={tested} />
					</FormGroup>

					<FormDisclosure
						title="Advanced"
						summary="Extra rclone flags for providers that need them."
						open={advanced}
						onOpenChange={setAdvanced}
					>
						<FlagList form={form} />
					</FormDisclosure>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add destination" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}

/** Extra flags passed to every rclone call: one per row. */
function FlagList({ form }: { form: UseFormReturn<DestinationFormValues> }) {
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "additionalFlags",
	});
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<span className="flex items-center gap-1.5 font-medium text-sm leading-none">
				Additional rclone flags
				<span className="font-normal text-muted-foreground">Optional</span>
			</span>
			{fields.map((row, index) => (
				<FormField
					key={row.id}
					control={form.control}
					name={`additionalFlags.${index}.value`}
					render={({ field }) => (
						<FormItem className="flex min-w-0 flex-col gap-2 space-y-0">
							<FormLabel className="sr-only">Flag {index + 1}</FormLabel>
							<div className="flex min-w-0 items-start gap-2">
								<FormControl>
									<Input
										{...field}
										placeholder="--s3-sign-accept-encoding=false"
										autoComplete="off"
										spellCheck={false}
										className="min-w-0 flex-1 font-mono text-[13px] md:text-[13px]"
									/>
								</FormControl>
								<Button
									type="button"
									variant="outline"
									size="icon-lg"
									aria-label={`Remove flag ${index + 1}`}
									title="Remove flag"
									onClick={() => remove(index)}
								>
									<RemoveIcon />
								</Button>
							</div>
							<FieldNote />
						</FormItem>
					)}
				/>
			))}
			{fields.length === 0 ? (
				<p className="text-[13px] text-muted-foreground leading-snug">
					Passed to every rclone call for this destination.
				</p>
			) : null}
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="w-fit"
				onClick={() => append({ value: "" })}
			>
				Add flag
			</Button>
		</div>
	);
}
