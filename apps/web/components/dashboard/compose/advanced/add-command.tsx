"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	SectionActions,
	SwitchField,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type ComposeCommandValues,
	composeCommandSchema,
	composeCommandValues,
} from "@/lib/run-command-form";
import { FormSection } from "../../application/form-kit";
import { composeIdOf, useCompose } from "../use-compose";

interface Props {
	composeId: string;
}

const code = "break-words font-mono text-[13px]";

export const AddCommandCompose = ({ composeId }: Props) => {
	const id = composeIdOf(composeId);
	const data = useCompose(composeId);
	const defaultCommand = useQuery(api.compose.deploy.defaultCommand, {
		composeId: id,
	});
	const update = useMutation(api.compose.crud.update);
	const stored = useMemo(
		() => (data ? composeCommandValues(data) : null),
		[data],
	);

	const form = useForm<ComposeCommandValues>({
		defaultValues: stored ?? composeCommandValues({}),
		resolver: standardSchemaResolver(composeCommandSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// The saved command replaces the values only while nothing is typed.
	const seen = useRef<ComposeCommandValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const save = useFormSave<ComposeCommandValues>({
		save: async (values) => {
			await update({
				composeId: id,
				command: values.command,
				pullImages: values.pullImages,
			});
			form.reset(values);
		},
		success: "Command updated",
		failure: "Couldn't update the command",
	});

	return (
		<FormSection
			title="Run command"
			description="Replaces the default deploy command. A custom command can change how logs and monitoring behave, so test it."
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
						hint={
							<>
								{data?.command ? "Runs:" : "Empty runs the default:"}{" "}
								<code className={code}>{defaultCommand}</code>
							</>
						}
					/>
					{data?.composeType === "docker-compose" ? (
						<SwitchField
							control={form.control}
							name="pullImages"
							label="Pull latest images on deploy"
							hint={
								<>
									Adds <code className={code}>--pull always</code> to the
									default command. No effect with a custom command.
								</>
							}
						/>
					) : null}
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
