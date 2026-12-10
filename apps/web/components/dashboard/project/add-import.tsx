"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation } from "convex/react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ImportReviewDialog } from "@/components/dashboard/application/advanced/import/import-review";
import { useFlowContext } from "@/components/project-pages/new-service/shared";
import { useServerNames } from "@/components/servers/use-server-states";
import { Form, FormControl } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	TextField,
	useFirstFieldFocus,
} from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import {
	type ImportBundleValues,
	importBundleDefaults,
	importBundleSchema,
	importBundleServerId,
	LOCAL_SERVER,
} from "@/lib/import-bundle-form";
import { serviceUrl } from "@/lib/navigation";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import { slugify } from "@/lib/slug";
import { previewedImport, type ReviewedTemplate } from "@/lib/template-import";

const FORM_ID = "import-bundle-form";

/** `/new/import/bundle`: a new compose service from a base64 bundle. The
    bundle is loaded and reviewed first; Import creates the service. */
export function ImportBundlePage() {
	const { environment, chooser } = useFlowContext();
	const back = `${chooser}/import`;
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={back}
				backLabel="Import"
				title="New compose from a bundle"
				description="A base64 export of a compose file with its config files. You review the services and mounts before anything is created."
			/>
			{environment === undefined ? (
				<FormSkeleton groups={2} />
			) : (
				<ImportBundleForm
					backHref={back}
					slug={slugify(environment?.project?.name)}
				/>
			)}
		</div>
	);
}

function ImportBundleForm({
	backHref,
	slug,
}: {
	backHref: string;
	slug: string;
}) {
	const { active } = useOrganization();
	const { environmentId, projectId } = useFlowContext();
	const router = useRouter();
	const focusFirst = useFirstFieldFocus(true);
	const servers = useServerNames()?.filter(
		(server) => server.state !== "notSetUp",
	);
	const [template, setTemplate] = useState<ReviewedTemplate | null>(null);
	const [reviewing, setReviewing] = useState(false);
	const [importing, setImporting] = useState(false);

	const form = useForm<ImportBundleValues>({
		defaultValues: importBundleDefaults(slug),
		resolver: standardSchemaResolver(importBundleSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	const previewTemplate = useAction(api.platform.templatesSync.preview);
	const createCompose = useMutation(api.compose.crud.create);
	const importCompose = useAction(api.compose.templates.importTemplate);

	const [loading, setLoading] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const load = async (values: ImportBundleValues) => {
		setLoading(true);
		setLoadError(null);
		try {
			const result = await previewTemplate({
				organizationId: active.id,
				appName: values.appName,
				base64: values.base64.trim(),
				serverId: importBundleServerId(values.serverId),
			});
			setTemplate({
				compose: result.composeFile,
				template: {
					domains: result.domains,
					envs: result.envs,
					mounts: result.mounts,
				},
			});
			setReviewing(true);
		} catch (caught) {
			const message = errorMessage(caught);
			setLoadError(message);
			toast.error("Couldn't load the bundle", { description: message });
		} finally {
			setLoading(false);
		}
	};

	const runImport = async () => {
		const values = form.getValues();
		setImporting(true);
		try {
			const composeId = await createCompose({
				name: values.name,
				appName: values.appName,
				environmentId: environmentId as Id<"environments">,
				composeType: "docker-compose",
				serverId: importBundleServerId(values.serverId) as
					| Id<"servers">
					| undefined,
			});
			await importCompose({
				composeId,
				base64: values.base64.trim(),
				...previewedImport(template),
			});
			toast.success("Compose imported");
			setReviewing(false);
			form.reset(values);
			router.push(
				serviceUrl({
					projectId,
					environmentId,
					kind: "compose",
					id: composeId,
				}),
			);
		} catch (caught) {
			toast.error("Couldn't import the bundle", {
				description: errorMessage(caught),
			});
		} finally {
			setImporting(false);
		}
	};

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(load)}
			>
				<FormBody>
					<FormGroup
						title="Service"
						description="The compose service the bundle becomes."
					>
						<FieldRow>
							<FieldBlock control={form.control} name="name" label="Name">
								{(field) => (
									<Input
										{...field}
										autoFocus={focusFirst}
										autoComplete="off"
										spellCheck={false}
										placeholder="My app"
										onChange={(event) => {
											const value = event.target.value;
											form.setValue(
												"appName",
												`${slug}-${slugify(value.trim())}`,
												{ shouldValidate: form.formState.submitCount > 0 },
											);
											field.onChange(value);
										}}
									/>
								)}
							</FieldBlock>
							<TextField
								control={form.control}
								name="appName"
								label="App name"
								mono
								placeholder="my-app"
								hint="Names its containers and volumes on the server."
							/>
						</FieldRow>
						{servers && servers.length > 0 ? (
							<FieldBlock
								control={form.control}
								name="serverId"
								label="Server"
								hint="The Panara Cloud host runs it unless you choose another server."
								wrapControl={false}
							>
								{(field) => (
									<Select
										names="server"
										value={field.value || LOCAL_SERVER}
										onValueChange={(value) =>
											field.onChange(value ?? LOCAL_SERVER)
										}
									>
										<FormControl>
											<SelectTrigger
												ref={field.ref}
												onBlur={field.onBlur}
												className="w-full"
											>
												<SelectValue />
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											<SelectItem value={LOCAL_SERVER}>
												Panara Cloud host
											</SelectItem>
											{servers.map((server) => (
												<SelectItem key={server._id} value={server._id}>
													{server.name}
													{server.ipAddress ? (
														<span className="font-mono text-muted-foreground text-xs">
															{server.ipAddress}
														</span>
													) : null}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								)}
							</FieldBlock>
						) : null}
					</FormGroup>
					<FormGroup
						title="Bundle"
						description="Loading shows what it sets up. Nothing is created until you import it."
					>
						<FieldBlock
							control={form.control}
							name="base64"
							label="Bundle (base64)"
						>
							{(field) => (
								<Textarea
									{...field}
									spellCheck={false}
									className="min-h-40 font-mono text-[13px] md:text-[13px]"
								/>
							)}
						</FieldBlock>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating
					submitLabel="Load bundle"
					savingLabel="Loading…"
					failureLabel="Couldn't load it."
					cancelHref={backHref}
					saving={loading}
					error={loadError}
				/>
			</form>
			<ImportReviewDialog
				open={reviewing}
				onOpenChange={(open) => {
					setReviewing(open);
					if (!open) setTemplate(null);
				}}
				template={template}
				importing={importing}
				onImport={() => void runImport()}
				description="Importing creates the service with this compose file, and gives it these environment variables, mounts and domains, including the new passwords and keys."
			/>
		</Form>
	);
}
