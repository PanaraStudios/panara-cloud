"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { DeleteIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	SectionActions,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type AppCommandValues,
	appCommandInput,
	appCommandSchema,
	appCommandValues,
} from "@/lib/run-command-form";
import { FormSection } from "../../form-kit";
import { useApplication } from "../../use-application";

interface Props {
	applicationId: string;
}

export const AddCommand = ({ applicationId }: Props) => {
	const data = useApplication(applicationId);
	const update = useMutation(api.applications.applications.update);
	const stored = useMemo(() => (data ? appCommandValues(data) : null), [data]);

	const form = useForm<AppCommandValues>({
		defaultValues: stored ?? appCommandValues({}),
		resolver: standardSchemaResolver(appCommandSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "args",
	});

	// The saved command replaces the values only while nothing is typed.
	const seen = useRef<AppCommandValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const save = useFormSave<AppCommandValues>({
		save: async (values) => {
			await update({
				applicationId: applicationId as Id<"applications">,
				...appCommandInput(values),
			});
			form.reset(values);
		},
		success: "Command updated",
		failure: "Couldn't update the command",
	});

	return (
		<FormSection
			title="Run command"
			description="Replaces the image's command when the container starts."
		>
			<Form {...form}>
				<form
					method="post"
					noValidate
					onSubmit={form.handleSubmit(save.submit)}
					className="flex flex-col gap-5"
				>
					<TextField
						control={form.control}
						name="command"
						label="Command"
						optional
						mono
						placeholder="/bin/sh"
						hint="Empty runs the image's own command."
					/>
					{fields.map((field, index) => (
						<TextField
							key={field.id}
							control={form.control}
							name={`args.${index}.value`}
							label={`Argument ${index + 1}`}
							mono
							placeholder={index === 0 ? "-c" : "echo Hello World"}
							addon={
								<Button
									type="button"
									variant="outline"
									size="icon-lg"
									aria-label={`Remove argument ${index + 1}`}
									title="Remove argument"
									onClick={() => remove(index)}
								>
									<DeleteIcon />
								</Button>
							}
						/>
					))}
					<Button
						type="button"
						variant="outline"
						className="w-fit"
						onClick={() => append({ value: "" })}
					>
						Add argument
					</Button>
					<SectionActions error={save.error}>
						<Button
							type="submit"
							isLoading={save.saving}
							disabledReason={form.formState.isDirty ? undefined : "No changes"}
						>
							Save
						</Button>
					</SectionActions>
				</form>
			</Form>
		</FormSection>
	);
};
