"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useEffect, useMemo, useRef } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import {
	type DatabaseType,
	databaseId,
	useDatabase,
} from "@/components/dashboard/database/use-database";
import { usePendingMutation } from "@/components/dashboard/shared/use-pending-mutation";
import { DeleteIcon } from "@/components/glyphs";
import { AlertBlock } from "@/components/shared/alert-block";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	SectionActions,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type DatabaseCommandValues,
	databaseCommandInput,
	databaseCommandSchema,
	databaseCommandValues,
	postgresMountMismatch,
} from "@/lib/run-command-form";
import { FormSection } from "../../application/form-kit";

const IMAGE_EXAMPLE: Record<DatabaseType, string> = {
	postgres: "postgres:18",
	mysql: "mysql:8",
	mariadb: "mariadb:11",
	mongo: "mongo:8",
	redis: "redis:8",
	libsql: "ghcr.io/tursodatabase/libsql-server:v0.24.32",
};

interface Props {
	id: string;
	type: DatabaseType;
}

export const ShowCustomCommand = ({ id, type }: Props) => {
	const data = useDatabase(id);
	const { mutateAsync } = usePendingMutation(api.databases.databases.update);
	const stored = useMemo(
		() => (data ? databaseCommandValues(data) : null),
		[data],
	);

	const form = useForm<DatabaseCommandValues>({
		defaultValues: stored ?? databaseCommandValues({}),
		resolver: standardSchemaResolver(databaseCommandSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "args",
	});

	// The saved settings replace the values only while nothing is typed.
	const seen = useRef<DatabaseCommandValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const dockerImage = useWatch({ control: form.control, name: "dockerImage" });
	const mountPathWarning =
		type === "postgres"
			? postgresMountMismatch(dockerImage, data?.mounts ?? [])
			: null;

	const save = useFormSave<DatabaseCommandValues>({
		save: async (values) => {
			await mutateAsync({
				databaseId: databaseId(id),
				...databaseCommandInput(values),
			});
			form.reset(values);
		},
		success: "Custom command updated",
		failure: "Couldn't update the custom command",
	});

	return (
		<FormSection
			title="Image and command"
			description="The image the database runs, and a command that replaces the image's own."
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
						name="dockerImage"
						label="Docker image"
						mono
						placeholder={IMAGE_EXAMPLE[type]}
					/>
					{mountPathWarning ? (
						<AlertBlock type="warning">
							This image expects its data directory under{" "}
							<code>{mountPathWarning.expectedPath}</code>, but the volume of
							this database is mounted at{" "}
							<code>{mountPathWarning.currentPath}</code>. Changing the image
							does not migrate existing data: Postgres may crash-loop or start
							with an empty database. Adjust the volume mount path in the
							Volumes section or keep a compatible image before saving.
						</AlertBlock>
					) : null}
					<TextField
						control={form.control}
						name="command"
						label="Command"
						optional
						mono
						placeholder={
							type === "libsql"
								? "sqld --db-path iku.db --http-listen-addr 0.0.0.0:8080 --grpc-listen-addr 0.0.0.0:5001 --admin-listen-addr 0.0.0.0:5000"
								: undefined
						}
						hint="Empty runs the image's own command."
					/>
					{fields.map((field, index) => (
						<TextField
							key={field.id}
							control={form.control}
							name={`args.${index}.value`}
							label={`Argument ${index + 1}`}
							mono
							placeholder={index === 0 ? "-c" : "redis-server --port 6379"}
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
