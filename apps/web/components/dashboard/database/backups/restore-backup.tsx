"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import {
	BackupFileField,
	StorageField,
} from "@/components/forms/backup-file-field";
import { ComposeServiceField } from "@/components/forms/compose-service-field";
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
import {
	ChoiceField,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormSaveError,
	FormSkeleton,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { COMPOSE_ENGINES } from "@/lib/backup-form";
import { useOrganization } from "@/lib/organization";
import {
	composeRestoreCredentials,
	type RestoreBackupValues,
	restoreCredentials,
	restoreDefaults,
	restoreSchema,
} from "@/lib/restore-backup-form";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import type { JobId } from "../../shared/job-logs";
import { type OpId, useBackupFiles } from "./use-backup-files";
import { useComposeServices } from "./use-compose-services";

/** The button that opens the restore page. */
export function RestoreBackupLink({ href }: { href: string }) {
	return (
		<Button
			variant="outline"
			nativeButton={false}
			render={<Link href={href} />}
		>
			Restore backup
		</Button>
	);
}

const FORM_ID = "restore-backup-form";
const PANEL_FORM_ID = "restore-panel-backup-form";

/** The files of the chosen S3 storage, for the backup file field. The
    bucket listing runs on the agent: each search starts one. */
function useRestoreFiles(
	destinationId: string,
	serverId: string | null | undefined,
) {
	const [search, setSearch] = useState("");
	const listFiles = useMutation(api.databases.destinations.listFiles);
	const [filesOpId, setFilesOpId] = useState<OpId | null>(null);
	useEffect(() => {
		if (!destinationId) {
			setFilesOpId(null);
			return;
		}
		let current = true;
		listFiles({
			destinationId: destinationId as Id<"destinations">,
			search,
			serverId: serverId ? (serverId as Id<"servers">) : undefined,
		})
			.then((result) => {
				if (current) setFilesOpId(result.opId);
			})
			.catch((error) => toast.error(errorMessage(error)));
		return () => {
			current = false;
		};
	}, [destinationId, search, serverId, listFiles]);
	const listing = useBackupFiles(filesOpId);
	const onSearch = useCallback((value: string) => setSearch(value), []);
	return { listing, onSearch };
}

/** Restore the panel's own data from a backup in S3 storage: two fields,
    so a dialog on Settings › Panel backups. Starting it opens the
    restore's job. */
export function RestorePanelBackupDialog() {
	const [open, setOpen] = useState(false);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger render={<Button variant="outline" />}>
				Restore backup
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Restore a panel backup</DialogTitle>
					<DialogDescription>
						Restores the panel's data from a backup in S3 storage. The restore
						runs as a job you can follow.
					</DialogDescription>
				</DialogHeader>
				{open ? <PanelRestoreFields onCancel={() => setOpen(false)} /> : null}
			</DialogContent>
		</Dialog>
	);
}

function PanelRestoreFields({ onCancel }: { onCancel: () => void }) {
	const router = useRouter();
	const { active } = useOrganization();
	const form = useForm<RestoreBackupValues>({
		defaultValues: restoreDefaults(),
		resolver: standardSchemaResolver(restoreSchema("panel")),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const destinations = useQuery(api.databases.destinations.list, {
		organizationId: active.id,
	});
	const destinationId = useWatch({
		control: form.control,
		name: "destinationId",
	});
	const { listing, onSearch } = useRestoreFiles(destinationId, undefined);
	const restorePanelBackup = useMutation(api.databases.panelBackups.restore);
	const save = useFormSave<RestoreBackupValues>({
		save: async (values) => {
			const started: JobId = await restorePanelBackup({
				destinationId: values.destinationId as Id<"destinations">,
				backupFile: values.backupFile,
			});
			router.push(`/activity/jobs/${started}`);
		},
		success: "Restore started",
		failure: "Couldn't start the restore",
	});
	return (
		<Form {...form}>
			<form
				id={PANEL_FORM_ID}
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
					files={listing.files}
					loading={listing.isPending && !listing.isError}
					onSearch={onSearch}
					disabledReason={
						destinationId ? undefined : "Choose the S3 storage first."
					}
				/>
				<FormSaveError error={save.error} label="Couldn't start the restore." />
			</form>
			<DialogFooter>
				<Button type="button" variant="ghost" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" form={PANEL_FORM_ID} isLoading={save.saving}>
					{save.saving ? "Starting…" : "Restore backup"}
				</Button>
			</DialogFooter>
		</Form>
	);
}

/** Restore a database dump from S3 storage into a database inside a
    compose stack. Starting it opens the restore's job. */
export function RestoreBackupForm({
	composeId,
	backHref,
}: {
	composeId: string;
	backHref: string;
}) {
	const compose = useQuery(api.compose.crud.one, {
		composeId: composeId as Id<"compose">,
	});
	if (compose === undefined) return <FormSkeleton groups={2} />;
	return (
		<RestoreFields
			composeId={composeId}
			serverId={compose?.serverId}
			backHref={backHref}
		/>
	);
}

function RestoreFields({
	composeId,
	serverId,
	backHref,
}: {
	composeId: string;
	serverId: string | null | undefined;
	backHref: string;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const form = useForm<RestoreBackupValues>({
		defaultValues: restoreDefaults(),
		resolver: standardSchemaResolver(restoreSchema("compose")),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const destinations = useQuery(api.databases.destinations.list, {
		organizationId: active.id,
	});
	const destinationId = useWatch({
		control: form.control,
		name: "destinationId",
	});
	const databaseType = useWatch({
		control: form.control,
		name: "databaseType",
	});
	const { listing, onSearch } = useRestoreFiles(destinationId, serverId);

	const services = useComposeServices(composeId, true);

	const restoreCompose = useAction(api.databases.backups.restoreCompose);

	const save = useFormSave<RestoreBackupValues>({
		save: async (values) => {
			const started: JobId = await restoreCompose({
				composeId: composeId as Id<"compose">,
				serviceName: values.serviceName,
				destinationId: values.destinationId as Id<"destinations">,
				backupFile: values.backupFile,
				databaseName: values.databaseName,
				databaseType: values.databaseType,
				...composeRestoreCredentials(values),
			});
			router.push(`/activity/jobs/${started}`);
		},
		success: "Restore started",
		failure: "Couldn't start the restore",
	});

	const needs = restoreCredentials(databaseType);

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
						title="Backup"
						description="The S3 storage the backup is in, and the file to restore."
					>
						<StorageField
							control={form.control}
							name="destinationId"
							destinations={destinations}
						/>
						<BackupFileField
							control={form.control}
							name="backupFile"
							files={listing.files}
							loading={listing.isPending && !listing.isError}
							onSearch={onSearch}
							disabledReason={
								destinationId ? undefined : "Choose the S3 storage first."
							}
						/>
					</FormGroup>

					<FormGroup
						title="Database"
						description="The database in the stack the file is restored into, and the account it signs in with."
					>
						<ChoiceField
							control={form.control}
							name="databaseType"
							label="Engine"
							options={COMPOSE_ENGINES}
							onChange={() => {
								form.setValue("databaseUser", "");
								form.setValue("databasePassword", "");
							}}
						/>
						<FieldRow>
							<ComposeServiceField
								control={form.control}
								name="serviceName"
								services={services.services}
								loading={services.isLoading}
								error={services.error?.message ?? null}
								onLoad={(from) => void services.load(from)}
							/>
							<TextField
								control={form.control}
								name="databaseName"
								label="Database name"
								placeholder="app"
								mono
							/>
						</FieldRow>
						<FieldRow>
							{needs.user ? (
								<TextField
									control={form.control}
									name="databaseUser"
									label="User"
									placeholder={databaseType}
								/>
							) : null}
							{needs.password ? (
								<TextField
									control={form.control}
									name="databasePassword"
									label={needs.rootPassword ? "Root password" : "Password"}
									type="password"
								/>
							) : null}
						</FieldRow>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating
					submitLabel="Restore backup"
					savingLabel="Starting…"
					failureLabel="Couldn't start the restore."
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
