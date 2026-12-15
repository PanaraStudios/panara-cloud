"use client";

/* The pieces the eleven Swarm sections share: the section itself (a
   disclosure with its own form, Clear and Save), the rule that the stored
   setting replaces the fields only while nothing is typed, and the lists of
   rows (constraints, labels, driver options). */

import { useEffect, useRef, useState } from "react";
import {
	type ArrayPath,
	type Control,
	type FieldArray,
	type FieldPath,
	type FieldValues,
	type UseFormReturn,
	useFieldArray,
	useWatch,
} from "react-hook-form";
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
	FieldNote,
	FormDisclosure,
	SectionActions,
	useFormSave,
} from "@/components/ui-kit/form";
import { RemoveIcon } from "@/components/ui-kit/form-icons";
import { type SwarmSectionId, swarmSection } from "@/lib/swarm-settings-form";
import { cn } from "@/lib/utils";
import {
	type ServiceType,
	type SettingsPatch,
	useServiceSettings,
} from "../../use-service-settings";

export type SwarmFormProps = {
	id: string;
	type: ServiceType;
};

/** The service's settings and `update`, for a section of the page. */
export const useSwarmSettings = ({ id, type }: SwarmFormProps) =>
	useServiceSettings(id, type);

/** The stored setting becomes the fields' values, but only while nothing
    has been typed: a live update never wipes an edit. */
export function useStoredValues<V extends FieldValues>(
	form: UseFormReturn<V>,
	stored: V,
) {
	const key = JSON.stringify(stored);
	const seen = useRef(key);
	useEffect(() => {
		if (seen.current === key) return;
		seen.current = key;
		if (!form.formState.isDirty) form.reset(JSON.parse(key) as V);
	}, [key, form]);
}

/** Saving one section: what it sends with `update`, and the toasts. A
    section sent as null was cleared. */
export function useSwarmSave<V extends FieldValues>({
	section,
	form,
	update,
	patch,
}: {
	section: SwarmSectionId;
	form: UseFormReturn<V>;
	update: (patch: SettingsPatch) => Promise<void>;
	patch: (values: V) => SettingsPatch;
}) {
	const { title } = swarmSection(section);
	return useFormSave<V>({
		save: async (values) => {
			await update(patch(values));
			form.reset(values);
		},
		success: (values) => {
			const cleared = Object.values(patch(values)).every(
				(value) => value === null,
			);
			return cleared
				? {
						title: `${title} cleared`,
						description: "Docker's default applies on the next deploy.",
					}
				: {
						title: `${title} saved`,
						description: "It applies on the next deploy.",
					};
		},
		failure: `Couldn't save the ${title.toLowerCase()}`,
	});
}

/** One section of the page: closed to one line while it holds nothing,
    open while it holds a setting or a field needs attention. Its Clear
    empties the fields (Save then clears the setting) unless `clearNow`
    clears the setting at once; Save waits for a change. */
export function SwarmSection<V extends FieldValues>({
	section,
	form,
	isSet,
	empty,
	save,
	clearNow,
	children,
}: {
	section: SwarmSectionId;
	form: UseFormReturn<V>;
	/** Whether the stored setting holds anything. */
	isSet: boolean;
	/** The fields of a section that holds nothing. */
	empty: V;
	save: {
		saving: boolean;
		error: string | null;
		submit: (values: V) => Promise<void>;
	};
	/** Clears the stored setting at once instead of only the fields. */
	clearNow?: { run: () => void; busy: boolean; error: string | null };
	children: React.ReactNode;
}) {
	const meta = swarmSection(section);
	const [open, setOpen] = useState(isSet);
	useEffect(() => {
		if (isSet) setOpen(true);
	}, [isSet]);
	const { isDirty, errors, submitCount } = form.formState;
	const hasErrors = submitCount > 0 && Object.keys(errors).length > 0;
	useEffect(() => {
		if (hasErrors) setOpen(true);
	}, [hasErrors]);
	const values = useWatch({ control: form.control });
	const blank = JSON.stringify(values) === JSON.stringify(empty);
	const clearReason = clearNow
		? !isSet && blank
			? "Nothing to clear"
			: undefined
		: blank
			? "Nothing to clear"
			: undefined;
	return (
		<FormDisclosure
			title={meta.title}
			summary={meta.description}
			closed={isSet ? "Customized." : meta.unset}
			open={open}
			onOpenChange={setOpen}
		>
			<Form {...form}>
				<form
					method="post"
					noValidate
					aria-label={meta.title}
					onSubmit={form.handleSubmit(save.submit)}
					className="flex min-w-0 flex-col gap-5"
				>
					{children}
					<SectionActions error={save.error ?? clearNow?.error ?? null}>
						<Button
							type="button"
							variant="ghost"
							isLoading={clearNow?.busy}
							disabledReason={save.saving ? "Saving…" : clearReason}
							onClick={() =>
								clearNow
									? clearNow.run()
									: form.reset(empty, { keepDefaultValues: true })
							}
						>
							Clear
						</Button>
						<Button
							type="submit"
							isLoading={save.saving}
							disabled={clearNow?.busy}
							disabledReason={isDirty ? undefined : "No changes"}
						>
							Save
						</Button>
					</SectionActions>
				</form>
			</Form>
		</FormDisclosure>
	);
}

/** The name of a list of rows, with "Optional" when it may stay empty. */
function ListLabel({
	label,
	optional,
}: {
	label: React.ReactNode;
	optional?: boolean;
}) {
	return (
		<span className="flex items-center gap-1.5 font-medium text-sm leading-none">
			{label}
			{optional ? (
				<span className="font-normal text-muted-foreground">Optional</span>
			) : null}
		</span>
	);
}

function RemoveRow({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<Button
			type="button"
			variant="outline"
			size="icon-lg"
			aria-label={label}
			title={label}
			onClick={onClick}
		>
			<RemoveIcon />
		</Button>
	);
}

/** One input of a row, labelled for assistive tech, its error under it. */
function RowInput<T extends FieldValues>({
	control,
	name,
	label,
	placeholder,
	mono,
	className,
}: {
	control: Control<T>;
	name: FieldPath<T>;
	label: string;
	placeholder?: string;
	mono?: boolean;
	className?: string;
}) {
	return (
		<FormField
			control={control}
			name={name}
			render={({ field }) => (
				<FormItem
					className={cn(
						"flex min-w-0 flex-1 flex-col gap-2 space-y-0",
						className,
					)}
				>
					<FormLabel className="sr-only">{label}</FormLabel>
					<FormControl>
						<Input
							{...field}
							value={field.value ?? ""}
							placeholder={placeholder}
							autoComplete="off"
							spellCheck={false}
							className={cn(mono && "font-mono text-[13px] md:text-[13px]")}
						/>
					</FormControl>
					<FieldNote />
				</FormItem>
			)}
		/>
	);
}

/** A list of single values, one per row (`{ value }` items): constraints,
    the parts of a health check's test. */
export function ValueRows<T extends FieldValues>({
	control,
	name,
	label,
	rowLabel,
	placeholder,
	hint,
	optional,
	addLabel,
	mono,
}: {
	control: Control<T>;
	name: ArrayPath<T>;
	label: React.ReactNode;
	/** "Constraint 2": names a row for assistive tech and its remove button. */
	rowLabel: string;
	placeholder?: (index: number) => string | undefined;
	hint?: React.ReactNode;
	optional?: boolean;
	addLabel: string;
	mono?: boolean;
}) {
	const { fields, append, remove } = useFieldArray({ control, name });
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<ListLabel label={label} optional={optional} />
			{fields.map((row, index) => (
				<div key={row.id} className="flex min-w-0 items-start gap-2">
					<RowInput
						control={control}
						name={`${name}.${index}.value` as FieldPath<T>}
						label={`${rowLabel} ${index + 1}`}
						placeholder={placeholder?.(index)}
						mono={mono}
					/>
					<RemoveRow
						label={`Remove ${rowLabel.toLowerCase()} ${index + 1}`}
						onClick={() => remove(index)}
					/>
				</div>
			))}
			{hint ? (
				<p className="text-[13px] text-muted-foreground leading-snug">{hint}</p>
			) : null}
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="w-fit"
				onClick={() => append({ value: "" } as FieldArray<T, ArrayPath<T>>)}
			>
				{addLabel}
			</Button>
		</div>
	);
}

/** A list of pairs, one per row (`{ key, value }` items, or the names the
    `keys` prop gives): labels, log driver and network driver options,
    platforms. */
export function PairRows<T extends FieldValues>({
	control,
	name,
	label,
	rowLabel,
	keys = ["key", "value"],
	names = ["key", "value"],
	placeholders,
	hint,
	optional,
	addLabel,
	mono,
}: {
	control: Control<T>;
	name: ArrayPath<T>;
	label: React.ReactNode;
	rowLabel: string;
	/** The two fields of an item. */
	keys?: readonly [string, string];
	/** What each input of a row is called ("key", "value"). */
	names?: readonly [string, string];
	placeholders?: readonly [string, string];
	hint?: React.ReactNode;
	optional?: boolean;
	addLabel: string;
	mono?: boolean;
}) {
	const { fields, append, remove } = useFieldArray({ control, name });
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<ListLabel label={label} optional={optional} />
			{fields.map((row, index) => (
				<div key={row.id} className="flex min-w-0 items-start gap-2">
					{keys.map((key, part) => (
						<RowInput
							key={key}
							control={control}
							name={`${name}.${index}.${key}` as FieldPath<T>}
							label={`${rowLabel} ${index + 1} ${names[part]}`}
							placeholder={placeholders?.[part]}
							mono={mono}
						/>
					))}
					<RemoveRow
						label={`Remove ${rowLabel.toLowerCase()} ${index + 1}`}
						onClick={() => remove(index)}
					/>
				</div>
			))}
			{hint ? (
				<p className="text-[13px] text-muted-foreground leading-snug">{hint}</p>
			) : null}
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="w-fit"
				onClick={() =>
					append({ [keys[0]]: "", [keys[1]]: "" } as FieldArray<
						T,
						ArrayPath<T>
					>)
				}
			>
				{addLabel}
			</Button>
		</div>
	);
}
