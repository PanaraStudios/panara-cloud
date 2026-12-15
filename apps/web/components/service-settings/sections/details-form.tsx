"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation } from "convex/react";
import { useEffect, useId, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
	FieldBlock,
	FieldRow,
	SectionActions,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import { CopyButton } from "@/components/ui-kit/primitives";
import { isDatabaseKind, type ServiceKind } from "@/lib/navigation";
import { SettingsBlock } from "../chrome";
import { useServiceBasics } from "../use-service";

const schema = z.object({
	name: z
		.string()
		.refine((value) => value.trim() !== "", "Enter a name for the service"),
	description: z.string(),
});

type Values = z.infer<typeof schema>;

// Name and description, inline (the old per-kind "Modify" dialogs).
export function ServiceDetailsForm({
	kind,
	id,
	children,
}: {
	kind: ServiceKind;
	id: string;
	/** Fields of the same block that save on their own (the icon). */
	children?: React.ReactNode;
}) {
	const basics = useServiceBasics(kind, id);
	const updateApplication = useMutation(api.applications.applications.update);
	const updateCompose = useMutation(api.compose.crud.update);
	const updateDatabase = useMutation(api.databases.databases.update);
	const name = basics?.name;
	const description = basics?.description;
	const stored = useMemo<Values | null>(
		() =>
			name === undefined ? null : { name, description: description ?? "" },
		[name, description],
	);
	const form = useForm<Values>({
		defaultValues: stored ?? { name: "", description: "" },
		resolver: standardSchemaResolver(schema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// The saved details replace the values only while nothing is typed.
	const seen = useRef<Values | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const save = useFormSave<Values>({
		save: async (values) => {
			const { name, description = "" } = values;
			if (kind === "application") {
				await updateApplication({
					applicationId: id as Id<"applications">,
					name,
					description,
				});
			} else if (kind === "compose") {
				await updateCompose({
					composeId: id as Id<"compose">,
					name,
					description,
				});
			} else if (isDatabaseKind(kind)) {
				await updateDatabase({
					databaseId: id as Id<"databases">,
					name,
					description,
				});
			}
			form.reset(values);
		},
		success: "Details saved",
		failure: "Couldn't save the details",
	});

	const dirty = form.formState.isDirty;
	const formId = useId();
	return (
		<SettingsBlock title="Details">
			<Form {...form}>
				<form
					method="post"
					id={formId}
					noValidate
					onSubmit={form.handleSubmit(save.submit)}
					className="flex flex-col gap-5"
				>
					<FieldRow>
						<TextField control={form.control} name="name" label="Name" />
						{basics?.appName ? (
							<div className="flex min-w-0 flex-col gap-2">
								<Label htmlFor="service-app-name">Service name</Label>
								<InputGroup>
									<InputGroupInput
										id="service-app-name"
										readOnly
										value={basics.appName}
										className="font-mono text-[13px] text-muted-foreground"
									/>
									<InputGroupAddon align="inline-end">
										<CopyButton value={basics.appName} label="Service name" />
									</InputGroupAddon>
								</InputGroup>
							</div>
						) : null}
					</FieldRow>
					<FieldBlock
						control={form.control}
						name="description"
						label="Description"
						optional
					>
						{(field) => (
							<Textarea
								{...field}
								className="min-h-16"
								placeholder="What this service does"
							/>
						)}
					</FieldBlock>
				</form>
			</Form>
			{children}
			<SectionActions error={save.error}>
				{dirty ? (
					<Button type="button" variant="ghost" onClick={() => form.reset()}>
						Discard
					</Button>
				) : null}
				<Button
					type="submit"
					form={formId}
					isLoading={save.saving}
					disabledReason={dirty ? undefined : "No changes"}
				>
					Save
				</Button>
			</SectionActions>
		</SettingsBlock>
	);
}
