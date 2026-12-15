"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { StorageField } from "@/components/forms/backup-file-field";
import { ComposeServiceField } from "@/components/forms/compose-service-field";
import { ScheduleField } from "@/components/forms/schedule-field";
import { ArchiveIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Form } from "@/components/ui/form";
import {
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
import { PickFromListIcon } from "@/components/ui-kit/form-icons";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { useRouter } from "@/lib/router";
import {
	type VolumeBackupFormValues,
	volumeBackupDefaults,
	volumeBackupFields,
	volumeBackupSchema,
	volumeBackupValues,
} from "@/lib/volume-backup-form";
import { useComposeServices } from "../schedules/use-compose-services";
import {
	useComposeMounts,
	type VolumeBackupServiceType,
	volumeOwner,
} from "./use-volume-owner";

type Props = {
	/** The application, compose or database the volume belongs to. */
	id: string;
	volumeBackupId?: string;
	type: VolumeBackupServiceType;
	/** Where Cancel and a save go back to. */
	backHref: string;
};

/** Create or edit a volume backup: a Docker volume copied to S3 storage on
    a schedule. */
export function VolumeBackupForm(props: Props) {
	const row = useQuery(
		api.databases.volumeBackups.get,
		props.volumeBackupId
			? { volumeBackupId: props.volumeBackupId as Id<"volumeBackups"> }
			: "skip",
	);
	const stored = useMemo(() => (row ? volumeBackupValues(row) : null), [row]);
	if (props.volumeBackupId && row === undefined)
		return <FormSkeleton groups={3} />;
	if (props.volumeBackupId && row === null) {
		return (
			<NotFoundState
				icon={ArchiveIcon}
				noun="volume backup"
				backHref={props.backHref}
				backLabel="Back to volume backups"
			/>
		);
	}
	return <VolumeBackupFields {...props} stored={stored} />;
}

const FORM_ID = "volume-backup-form";

function VolumeBackupFields({
	id,
	volumeBackupId,
	type,
	backHref,
	stored,
}: Props & { stored: VolumeBackupFormValues | null }) {
	const router = useRouter();
	const { active } = useOrganization();
	const permissions = usePermissions();
	const creating = !volumeBackupId;
	const compose = type === "compose";
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<VolumeBackupFormValues>({
		defaultValues: stored ?? volumeBackupDefaults(),
		resolver: standardSchemaResolver(volumeBackupSchema(compose)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved backup is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const destinations = useQuery(api.databases.destinations.list, {
		organizationId: active.id,
	});
	const applicationMounts = useQuery(
		api.applications.mounts.list,
		permissions.volume.read && type === "application"
			? { applicationId: id as Id<"applications"> }
			: "skip",
	);
	const [cacheType, setCacheType] = useState<"cache" | "fetch">("cache");
	const services = useComposeServices(id, cacheType, compose);
	const serviceName = useWatch({ control: form.control, name: "serviceName" });
	const composeMounts = useComposeMounts(id, serviceName, compose);
	const volumes = (
		type === "application"
			? applicationMounts?.flatMap((mount) =>
					mount.type === "volume" ? [mount.volumeName] : [],
				)
			: compose
				? composeMounts?.map((mount) => mount.Name)
				: undefined
	)?.filter((name): name is string => !!name);

	const createVolumeBackup = useMutation(api.databases.volumeBackups.create);
	const updateVolumeBackup = useMutation(api.databases.volumeBackups.update);

	const save = useFormSave<VolumeBackupFormValues>({
		save: async (values) => {
			const fields = {
				...volumeBackupFields(values),
				destinationId: values.destinationId as Id<"destinations">,
			};
			if (volumeBackupId) {
				await updateVolumeBackup({
					volumeBackupId: volumeBackupId as Id<"volumeBackups">,
					...fields,
				});
			} else {
				await createVolumeBackup({ owner: volumeOwner(type, id), ...fields });
			}
		},
		success: creating ? "Volume backup created" : "Volume backup saved",
		failure: creating
			? "Couldn't create the volume backup"
			: "Couldn't save the volume backup",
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
						title="Volume"
						description="The Docker volume that is copied, and the backup's name in lists."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Daily volume backup"
							autoFocus={focusFirst}
						/>
						{compose ? (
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
						<TextField
							control={form.control}
							name="volumeName"
							label="Volume name"
							placeholder="my-volume-name"
							mono
							hint={
								volumes?.length
									? "Type it, or choose one of the service's volumes with the button beside it."
									: type === "application" || compose
										? "The volume's name in Docker. The service's volumes are listed here once it has some."
										: "The volume's name in Docker."
							}
							addon={(field) =>
								volumes?.length ? (
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													type="button"
													variant="outline"
													size="icon-lg"
													aria-label="Choose one of the service's volumes"
												/>
											}
										>
											<PickFromListIcon />
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end" className="min-w-56">
											<DropdownMenuLabel>
												The service's volumes
											</DropdownMenuLabel>
											{volumes.map((volume) => (
												<DropdownMenuItem
													key={volume}
													onClick={() => field.onChange(volume)}
												>
													<span className="font-mono text-[13px]">
														{volume}
													</span>
												</DropdownMenuItem>
											))}
										</DropdownMenuContent>
									</DropdownMenu>
								) : (
									<></>
								)
							}
						/>
					</FormGroup>

					<FormGroup
						title="Storage"
						description="The S3 bucket the copies go to, and how many are kept."
					>
						<StorageField
							control={form.control}
							name="destinationId"
							destinations={destinations}
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="prefix"
								label="Prefix"
								optional
								placeholder="backup-"
								mono
								hint="Where in the bucket the copies go."
							/>
							<TextField
								control={form.control}
								name="keepLatestCount"
								label="Keep the latest"
								optional
								inputMode="numeric"
								placeholder="All"
								hint="Older copies are deleted. Empty keeps them all."
							/>
						</FieldRow>
					</FormGroup>

					<FormGroup
						title="When"
						description="Each run's output is kept in its log."
					>
						<ScheduleField control={form.control} name="cronExpression" />
						<SwitchField
							control={form.control}
							name="turnOff"
							label="Stop the container during backup"
							hint="Prevents corrupted files. The service is down while the backup runs."
						/>
						<SwitchField
							control={form.control}
							name="enabled"
							label="Enabled"
							hint="Turned off, the backup is kept but doesn't run."
						/>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add volume backup" : "Save"}
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
