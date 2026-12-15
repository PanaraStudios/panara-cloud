"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useComposeServices } from "@/components/dashboard/database/backups/use-compose-services";
import { ComposeServiceField } from "@/components/forms/compose-service-field";
import { ScheduleField } from "@/components/forms/schedule-field";
import { BackupIcon } from "@/components/glyphs";
import { Form, FormControl } from "@/components/ui/form";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	ChoiceField,
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormSkeleton,
	SwitchField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import {
	type BackupDatabaseType,
	type BackupFormValues,
	backupDefaults,
	backupPassword,
	backupSchema,
	COMPOSE_ENGINES,
	credentialFields,
	fixedDatabase,
	panelBackupFields,
	panelBackupValues,
	serviceBackupFields,
	serviceBackupValues,
} from "@/lib/backup-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";

/** Whose backups these are: a database service, a compose stack (one of
    its services is the database) or the panel itself. */
export type BackupOwner =
	| {
			kind: "database";
			id: string;
			databaseType: Exclude<BackupDatabaseType, "web-server">;
	  }
	| { kind: "compose"; id: string }
	| { kind: "panel" };

const FORM_ID = "backup-schedule-form";

/** Create or edit a backup schedule (`…/backups/new`, `…/backups/<id>`). */
export function BackupScheduleForm({
	owner,
	backupId,
	backHref,
}: {
	owner: BackupOwner;
	backupId?: string;
	backHref: string;
}) {
	const panel = owner.kind === "panel";
	const serviceBackup = useQuery(
		api.databases.backups.get,
		backupId && !panel
			? { backupId: backupId as Id<"databaseBackups"> }
			: "skip",
	);
	const panelBackups = useQuery(
		api.databases.panelBackups.list,
		backupId && panel ? {} : "skip",
	);
	const stored = useMemo(() => {
		if (!backupId) return null;
		if (panel) {
			if (panelBackups === undefined) return undefined;
			const row = panelBackups.find((backup) => backup._id === backupId);
			return row ? panelBackupValues(row) : "missing";
		}
		if (serviceBackup === undefined) return undefined;
		return serviceBackup ? serviceBackupValues(serviceBackup) : "missing";
	}, [backupId, panel, panelBackups, serviceBackup]);

	if (stored === undefined) return <FormSkeleton groups={3} />;
	if (stored === "missing") {
		return (
			<NotFoundState
				icon={BackupIcon}
				noun="backup schedule"
				backHref={backHref}
				backLabel="Back to backups"
			/>
		);
	}
	return (
		<BackupScheduleFields
			owner={owner}
			backupId={backupId}
			backHref={backHref}
			initial={
				stored ??
				backupDefaults(
					owner.kind === "compose" ? "compose" : "database",
					owner.kind === "panel"
						? "web-server"
						: owner.kind === "compose"
							? "postgres"
							: owner.databaseType,
				)
			}
		/>
	);
}

function BackupScheduleFields({
	owner,
	backupId,
	backHref,
	initial,
}: {
	owner: BackupOwner;
	backupId?: string;
	backHref: string;
	initial: BackupFormValues;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !backupId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<BackupFormValues>({
		defaultValues: initial,
		resolver: standardSchemaResolver(backupSchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const compose = initial.backupType === "compose";
	const panel = owner.kind === "panel";
	const databaseType = useWatch({
		control: form.control,
		name: "databaseType",
	});
	const needs = credentialFields(databaseType);
	const fixed = fixedDatabase(databaseType);

	// The stored schedule can change while the page is open; take it in only
	// while nothing has been edited here.
	const seen = useRef(initial);
	useEffect(() => {
		if (seen.current === initial) return;
		seen.current = initial;
		if (!form.formState.isDirty) form.reset(initial);
	}, [initial, form]);

	const destinations = useQuery(api.databases.destinations.list, {
		organizationId: active.id,
	});
	const services = useComposeServices(
		owner.kind === "compose" ? owner.id : undefined,
		compose,
	);

	const createServiceBackup = useMutation(api.databases.backups.create);
	const updateServiceBackup = useMutation(api.databases.backups.update);
	const setCredentials = useAction(api.databases.backups.setCredentials);
	const createPanelBackup = useMutation(api.databases.panelBackups.create);
	const updatePanelBackup = useMutation(api.databases.panelBackups.update);

	const save = useFormSave<BackupFormValues>({
		save: async (values) => {
			if (owner.kind === "panel") {
				const fields = {
					...panelBackupFields(values),
					destinationId: values.destinationId as Id<"destinations">,
				};
				if (backupId) {
					await updatePanelBackup({
						panelBackupId: backupId as Id<"panelBackups">,
						...fields,
					});
				} else {
					await createPanelBackup(fields);
				}
				return;
			}
			const fields = {
				...serviceBackupFields(values),
				destinationId: values.destinationId as Id<"destinations">,
			};
			const savedId =
				backupId ??
				(await createServiceBackup({
					owner: {
						kind: values.backupType === "compose" ? "compose" : "database",
						id: owner.id,
					},
					...fields,
				}));
			if (backupId) {
				await updateServiceBackup({
					backupId: backupId as Id<"databaseBackups">,
					...fields,
				});
			}
			const password = backupPassword(values);
			if (password) {
				await setCredentials({
					backupId: savedId as Id<"databaseBackups">,
					password,
				});
			}
		},
		success: creating ? "Backup schedule created" : "Backup schedule saved",
		failure: creating
			? "Couldn't create the backup schedule"
			: "Couldn't save the backup schedule",
		onSaved: () => router.push(backHref),
	});

	const databaseField = fixed ? null : (
		<TextField
			control={form.control}
			name="database"
			label="Database name"
			placeholder={
				compose ? "app" : databaseType === "mongo" ? "admin" : "postgres"
			}
			hint={compose ? "The database inside that service." : undefined}
			mono
			autoFocus={focusFirst && !compose}
		/>
	);
	const destinationList = destinations ?? [];

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit)}
			>
				<FormBody>
					{compose ? (
						<FormGroup
							title="Database"
							description="Which database in the stack to dump, and the account the dump signs in with."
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
								{databaseField}
							</FieldRow>
							{needs.user || needs.password ? (
								<FieldRow>
									{needs.user ? (
										<TextField
											control={form.control}
											name="databaseUser"
											label="User"
											placeholder={databaseType}
											autoComplete="off"
										/>
									) : null}
									{needs.password ? (
										<TextField
											control={form.control}
											name="databasePassword"
											label={needs.rootPassword ? "Root password" : "Password"}
											type="password"
											placeholder={creating ? "" : "Saved"}
											hint={
												creating
													? "Stored encrypted; it is never shown again."
													: "Leave it empty to keep the saved password."
											}
										/>
									) : null}
								</FieldRow>
							) : null}
						</FormGroup>
					) : null}

					<FormGroup
						title={compose || fixed ? "Schedule" : "Backup"}
						description={
							panel
								? "When the panel's own data is dumped."
								: compose || fixed
									? "When the dump runs."
									: "What is dumped, and when."
						}
					>
						{!compose && databaseField ? (
							<FieldRow>{databaseField}</FieldRow>
						) : null}
						<ScheduleField control={form.control} name="schedule" />
						<SwitchField
							control={form.control}
							name="enabled"
							label="Enabled"
							hint="Turned off, the schedule is kept but doesn't run."
						/>
					</FormGroup>

					<FormGroup
						title="Storage"
						description="The S3 bucket the files go to, and how many are kept."
					>
						<FieldRow>
							<FieldBlock
								control={form.control}
								name="destinationId"
								label="S3 storage"
								wrapControl={false}
								hint={
									destinations !== undefined && destinationList.length === 0 ? (
										<>
											No S3 storage yet.{" "}
											<Link
												href="/settings/s3/new"
												className="font-medium text-link underline-offset-4 hover:underline"
											>
												Add S3 storage
											</Link>
										</>
									) : undefined
								}
							>
								{(field, state) => (
									<Select
										names="storage"
										value={field.value || null}
										onValueChange={(value) => field.onChange(value ?? "")}
										disabled={destinations === undefined}
									>
										<FormControl>
											<SelectTrigger
												ref={field.ref}
												onBlur={field.onBlur}
												aria-invalid={!!state.error}
												className="w-full"
											>
												<SelectValue
													placeholder={
														destinations === undefined
															? "Loading…"
															: "Choose S3 storage"
													}
												/>
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											{destinationList.map((destination) => (
												<SelectItem
													key={destination._id}
													value={destination._id}
												>
													{destination.name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								)}
							</FieldBlock>
							<TextField
								control={form.control}
								name="prefix"
								label="Folder"
								placeholder="/"
								hint="Where in the bucket the files go. / is its root."
								mono
							/>
							{panel ? null : (
								<TextField
									control={form.control}
									name="customName"
									label="File name"
									optional
									placeholder="my-backup"
									hint="Each file's name starts with it, then the date and time."
									mono
								/>
							)}
							<TextField
								control={form.control}
								name="keepLatestCount"
								label="Keep the latest"
								optional
								inputMode="numeric"
								placeholder="All"
								hint="Only this schedule's newest files are kept. Empty keeps them all."
							/>
						</FieldRow>
						{panel ? (
							<SwitchField
								control={form.control}
								name="includeEncryptionKey"
								label="Include secrets"
								hint="Stores the encryption key, auth secret and agent signing keys inside the backup so the panel can be restored on a new server. Anyone with the backup file can decrypt your secrets."
							/>
						) : null}
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Create schedule" : "Save"}
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
