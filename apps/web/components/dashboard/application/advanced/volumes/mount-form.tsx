"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useConvex, useMutation } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { DiskIcon, DownloadIcon } from "@/components/glyphs";
import { MOUNT_ICONS } from "@/components/icons/service-icons";
import { runtimeOf, useService } from "@/components/service/service-context";
import { lineCount } from "@/components/service-settings/sections/volumes";
import { useServiceRef } from "@/components/service-settings/use-service-ref";
import { AlertBlock } from "@/components/shared/alert-block";
import { CodeEditor } from "@/components/shared/code-editor";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	ChoiceField,
	FieldBlock,
	FormBar,
	FormBody,
	FormGroup,
	FormSkeleton,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { waitForOp } from "@/lib/host-data";
import {
	baseName,
	hostFileState,
	type MountFormValues,
	type MountServiceKind,
	type MountType,
	mountDefaults,
	mountFileName,
	mountInput,
	mountLanguage,
	mountPathOptional,
	mountSchema,
	mountValues,
} from "@/lib/mount-form";
import { usePermissions } from "@/lib/permissions";
import { useRouter, useSearchParams } from "@/lib/router";
import { useMountMutations, useServiceMounts } from "./use-mounts";

const TYPES = [
	{ value: "volume", label: "Volume", icon: MOUNT_ICONS.volume },
	{ value: "bind", label: "Bind", icon: MOUNT_ICONS.bind },
	{ value: "file", label: "File", icon: MOUNT_ICONS.file },
] as const satisfies readonly {
	value: MountType;
	label: string;
	icon: unknown;
}[];

type Props = {
	/** The mount to edit; a new one when absent. */
	mountId?: string;
	/** Where Cancel and a save go back to. */
	backHref: string;
};

/** Add or edit one mount of a service: a Docker volume, a directory on the
    server, or a file written here. */
export function MountForm({ mountId, backHref }: Props) {
	const ref = useServiceRef();
	const permissions = usePermissions();
	const kind = ref?.kind ?? "application";
	const mounts = useServiceMounts(ref?.id, kind);
	const existing = mountId
		? mounts?.find((mount) => mount._id === mountId)
		: undefined;
	const stored = useMemo(
		() => (existing ? mountValues(existing) : null),
		[existing],
	);
	if (!ref || !permissions.volume.create) return null;
	if (mountId && mounts === undefined) return <FormSkeleton groups={2} />;
	if (mountId && !existing) {
		return (
			<NotFoundState
				icon={DiskIcon}
				noun="mount"
				backHref={backHref}
				backLabel="Back to volumes"
			/>
		);
	}
	return (
		<MountFields
			serviceId={ref.id}
			kind={kind}
			mountId={mountId}
			backHref={backHref}
			stored={stored}
		/>
	);
}

const FORM_ID = "mount-form";

/** How long the form waits for the agent to read the file on the server. */
const HOST_READ_TIMEOUT_MS = 30_000;

type FileOnHost =
	| { found: false }
	| { found: true; tooLarge: true }
	| { found: true; content: string };

/** The copy of a saved file mount on the server, read once when its form
    opens: null until it is read, and null for good when it can't be (the
    service never deployed, no permission, the agent didn't answer, the
    file is missing or too large). The form never waits for it. */
function useFileOnHost(mountId: string | undefined, enabled: boolean) {
	const convex = useConvex();
	const readFileOnHost = useMutation(api.infra.mounts.readFileOnHost);
	const [content, setContent] = useState<string | null>(null);
	useEffect(() => {
		setContent(null);
		if (!mountId || !enabled) return;
		let current = true;
		readFileOnHost({ mountId: mountId as Id<"mounts"> })
			.then((jobId) =>
				waitForOp<FileOnHost>(convex, jobId, HOST_READ_TIMEOUT_MS),
			)
			.then((file) => {
				if (current && file.found && "content" in file) {
					setContent(file.content);
				}
			})
			.catch(() => {});
		return () => {
			current = false;
		};
	}, [mountId, enabled, convex, readFileOnHost]);
	return content;
}

function MountFields({
	serviceId,
	kind,
	mountId,
	backHref,
	stored,
}: Props & {
	serviceId: string;
	kind: MountServiceKind;
	stored: MountFormValues | null;
}) {
	const router = useRouter();
	const params = useSearchParams();
	const { service, pending } = useService();
	const permissions = usePermissions();
	const creating = !mountId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<MountFormValues>({
		defaultValues: stored ?? mountDefaults(params.get("type")),
		resolver: standardSchemaResolver(mountSchema(kind)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved mount is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const [type, mountPath, filePath, content] = useWatch({
		control: form.control,
		name: ["type", "mountPath", "filePath", "content"],
	});
	const pathOptional = mountPathOptional(kind, type);
	const fileName = mountFileName({
		type,
		mountPath,
		filePath,
		content,
		source: "",
	});

	// Editing a saved file of a service that has run, the server's copy may
	// have been changed there; say so and offer it, never block on it.
	const onHost = useFileOnHost(
		mountId,
		stored?.type === "file" &&
			permissions.volume.read &&
			runtimeOf(pending)?.deployed === true,
	);
	const hostState =
		stored?.type === "file"
			? hostFileState(stored.content, onHost, content)
			: null;

	const { create, update } = useMountMutations(kind);
	const save = useFormSave<MountFormValues>({
		save: async (values) => {
			const mount = mountInput(values);
			if (mountId) await update(mountId, mount);
			else await create(serviceId, mount);
		},
		success: creating ? "Mount added" : "Mount saved",
		failure: creating ? "Couldn't add the mount" : "Couldn't save the mount",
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
						title="Mount"
						description={`Saving stages the change; ${service.name} picks it up on the next deploy${type === "file" ? " (a restart is enough)" : ""}.`}
					>
						<ChoiceField
							control={form.control}
							name="type"
							label="Type"
							options={TYPES}
							onChange={() => form.clearErrors()}
						/>
						<TextField
							control={form.control}
							name="mountPath"
							label="Mount path in container"
							optional={pathOptional}
							mono
							autoFocus={focusFirst}
							placeholder={
								type === "file" ? "/etc/nginx/conf.d/default.conf" : "/app/data"
							}
							hint={
								pathOptional
									? "Empty writes the file next to the compose file."
									: undefined
							}
						/>
						{type === "volume" ? (
							<TextField
								control={form.control}
								name="source"
								label="Volume name"
								mono
								placeholder={`${service.appName}-data`}
								hint="A Docker volume on the server. It survives deploys and is kept when the mount is removed."
							/>
						) : type === "bind" ? (
							<TextField
								control={form.control}
								name="source"
								label="Host path"
								mono
								placeholder="/srv/data"
								hint={`A directory on ${service.serverName ?? "the server"}, mounted as is.`}
							/>
						) : null}
					</FormGroup>
					{type === "file" ? (
						<FormGroup
							title="File"
							description="Written on the server and mounted into the container."
						>
							<TextField
								control={form.control}
								name="filePath"
								label="File name"
								optional
								mono
								placeholder={baseName(mountPath.trim()) || "config.env"}
								hint={`Empty takes the name from the mount path. Stored in ../files/${fileName || "…"}`}
							/>
							{hostState === "differs" ? (
								<div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
									<AlertBlock
										type="warning"
										className="min-w-0 flex-[1_1_18rem]"
									>
										The file on the server differs from the content saved here.
										It was edited on the server, or the saved content isn't
										deployed yet.
									</AlertBlock>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={() =>
											form.setValue("content", onHost ?? "", {
												shouldDirty: true,
											})
										}
									>
										<DownloadIcon data-icon="inline-start" />
										Load the server's version
									</Button>
								</div>
							) : hostState === "loaded" ? (
								<AlertBlock type="info">
									The editor shows the server's version. Save to keep it.
								</AlertBlock>
							) : null}
							<FieldBlock
								control={form.control}
								name="content"
								label="Content"
								hint={`${lineCount(content)} lines`}
							>
								{(field) => (
									<CodeEditor
										language={mountLanguage(filePath || mountPath)}
										value={field.value}
										onChange={field.onChange}
										onBlur={field.onBlur}
										placeholder={"NODE_ENV=production\nPORT=3000\n"}
										wrapperClassName="min-h-80 max-h-[60vh]"
										className="min-h-80 font-mono"
									/>
								)}
							</FieldBlock>
						</FormGroup>
					) : null}
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add mount" : "Save"}
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
