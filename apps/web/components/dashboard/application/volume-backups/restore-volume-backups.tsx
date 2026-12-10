"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useCallback, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
	BackupFileField,
	StorageField,
} from "@/components/forms/backup-file-field";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Form } from "@/components/ui/form";
import { TextField, useFormSave } from "@/components/ui-kit/form";
import { FieldErrorIcon } from "@/components/ui-kit/form-icons";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import {
	useBackupFiles,
	type VolumeBackupServiceType,
	volumeOwner,
} from "./use-volume-owner";

interface Props {
	id: string;
	type: VolumeBackupServiceType;
	serverId?: string;
	trigger?: React.ReactNode;
}

const schema = z
	.object({
		destinationId: z.string(),
		backupFile: z.string(),
		volumeName: z.string(),
	})
	.superRefine((values, ctx) => {
		const issue = (path: string, message: string) =>
			ctx.addIssue({ code: "custom", path: [path], message });
		if (!values.destinationId)
			issue("destinationId", "Choose the S3 storage the backup is in");
		if (!values.backupFile)
			issue("backupFile", "Choose the backup file to restore");
		if (!values.volumeName) issue("volumeName", "Enter the volume's name");
	});

type Values = z.infer<typeof schema>;

const FORM_ID = "restore-volume-backup-form";

/** Restore a volume backup: three fields, so a dialog. Starting it opens
    the restore's job. */
export const RestoreVolumeBackups = ({
	id,
	type,
	serverId,
	trigger,
}: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	const { active } = useOrganization();
	const router = useRouter();
	const destinations = useQuery(
		api.databases.destinations.list,
		isOpen ? { organizationId: active.id } : "skip",
	);
	const form = useForm<Values>({
		defaultValues: { destinationId: "", backupFile: "", volumeName: "" },
		resolver: standardSchemaResolver(schema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const destinationId = useWatch({
		control: form.control,
		name: "destinationId",
	});
	const [search, setSearch] = useState("");
	const onSearch = useCallback((value: string) => setSearch(value), []);
	const { data: files, isPending } = useBackupFiles(
		destinationId,
		search,
		serverId,
		isOpen,
	);

	const restore = useMutation(api.databases.volumeBackups.restore);
	const save = useFormSave<Values>({
		save: async (values) => {
			const jobId = await restore({
				owner: volumeOwner(type, id),
				destinationId: values.destinationId as Id<"destinations">,
				volumeName: values.volumeName,
				backupFile: values.backupFile,
			});
			setIsOpen(false);
			router.push(`/activity/jobs/${jobId}`);
		},
		success: "Restore started",
		failure: "Couldn't start the restore",
	});

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				if (!open) form.reset();
			}}
		>
			<DialogTrigger
				render={
					(trigger ?? (
						<Button variant="outline">Restore volume backup</Button>
					)) as React.ReactElement
				}
			/>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Restore volume backup</DialogTitle>
					<DialogDescription>
						Pick a destination and a backup file. The volume must not be in use
						by another container.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						id={FORM_ID}
						method="post"
						noValidate
						onSubmit={form.handleSubmit(save.submit)}
						className="flex flex-col gap-5"
					>
						<StorageField
							control={form.control}
							name="destinationId"
							destinations={destinations}
						/>
						<BackupFileField
							control={form.control}
							name="backupFile"
							files={files}
							loading={isPending}
							onSearch={onSearch}
							disabledReason={
								destinationId ? undefined : "Choose the S3 storage first."
							}
						/>
						<TextField
							control={form.control}
							name="volumeName"
							label="Volume name"
							placeholder="my-volume"
							mono
							hint="The Docker volume the files are restored into."
						/>
						{save.error ? (
							<p
								role="alert"
								className="flex items-start gap-1.5 text-destructive text-sm"
							>
								<FieldErrorIcon
									aria-hidden
									className="mt-0.5 size-4 shrink-0"
								/>
								<span>
									Couldn't start the restore.{" "}
									<span className="text-muted-foreground">{save.error}</span>
								</span>
							</p>
						) : null}
					</form>
				</Form>
				<DialogFooter>
					<Button
						type="button"
						variant="ghost"
						onClick={() => setIsOpen(false)}
					>
						Cancel
					</Button>
					<Button type="submit" form={FORM_ID} isLoading={save.saving}>
						Restore
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
