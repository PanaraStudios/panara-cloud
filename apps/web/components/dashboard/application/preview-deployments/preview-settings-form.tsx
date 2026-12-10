"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { EnvField } from "@/components/forms/env-field";
import { CloseIcon } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Form, FormControl } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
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
	useFormSave,
} from "@/components/ui-kit/form";
import {
	CUSTOM_RESOLVER_OPTION,
	RESOLVER_NAME_LABEL,
	RESOLVER_NAME_PLACEHOLDER,
} from "@/lib/certificate-label";
import { isSslipHost } from "@/lib/domain-form";
import { usePermissions } from "@/lib/permissions";
import {
	addPreviewLabel,
	type PreviewSettingsValues,
	previewEnvironmentFields,
	previewSettingsFields,
	previewSettingsSchema,
	previewSettingsValues,
} from "@/lib/preview-form";
import { useRouter } from "@/lib/router";

const NOTE_LINK = "font-medium text-link underline-offset-4 hover:underline";

const CERTIFICATES = [
	{ value: "none", label: "None" },
	{ value: "letsencrypt", label: "Let's Encrypt" },
	{ value: "custom", label: CUSTOM_RESOLVER_OPTION },
] as const;

/** The settings every pull request preview of an application gets:
    domain, limits, HTTPS and environment. */
export function PreviewSettingsForm({
	applicationId,
	backHref,
}: {
	applicationId: string;
	/** The previews section: Cancel and a save go back to it. */
	backHref: string;
}) {
	const permissions = usePermissions();
	const appId = applicationId as Id<"applications">;
	const app = useQuery(api.applications.applications.get, {
		applicationId: appId,
	});
	const readEnv = permissions.envVars.read;
	const environment = useQuery(
		api.applications.applications.getEnvironment,
		readEnv ? { applicationId: appId } : "skip",
	);
	const stored = useMemo(
		() =>
			app?.preview ? previewSettingsValues(app.preview, environment) : null,
		[app?.preview, environment],
	);
	if (!app || (readEnv && environment === undefined) || !stored) {
		return <FormSkeleton groups={3} />;
	}
	return (
		<PreviewSettingsFields
			appId={appId}
			backHref={backHref}
			stored={stored}
			dockerfile={app.build.type === "dockerfile"}
			readEnv={readEnv}
		/>
	);
}

const FORM_ID = "preview-settings-form";

function PreviewSettingsFields({
	appId,
	backHref,
	stored,
	dockerfile,
	readEnv,
}: {
	appId: Id<"applications">;
	backHref: string;
	stored: PreviewSettingsValues;
	dockerfile: boolean;
	/** Someone who can't read the environment doesn't see it here, and a
	    save of theirs leaves it as it is instead of emptying it. */
	readEnv: boolean;
}) {
	const router = useRouter();
	const form = useForm<PreviewSettingsValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(previewSettingsSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved settings is taken in only while nothing
	// has been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const [https, wildcard, certificateType] = useWatch({
		control: form.control,
		name: ["https", "wildcard", "certificateType"],
	});
	const [label, setLabel] = useState("");

	const savePreviewSettings = useMutation(
		api.applications.applications.savePreviewSettings,
	);
	const saveEnvironment = useAction(
		api.applications.applications.saveEnvironment,
	);
	const save = useFormSave<PreviewSettingsValues>({
		save: async (values) => {
			await Promise.all([
				savePreviewSettings({
					applicationId: appId,
					...previewSettingsFields(values),
				}),
				readEnv
					? saveEnvironment({
							applicationId: appId,
							...previewEnvironmentFields(values),
						})
					: null,
			]);
		},
		success: "Preview settings saved",
		failure: "Couldn't save the preview settings",
		onSaved: () => router.push(backHref),
	});

	const addLabel = (list: string[], onChange: (next: string[]) => void) => {
		const next = addPreviewLabel(list, label);
		if (!next) return;
		onChange(next);
		setLabel("");
	};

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
						title="Previews"
						description="Which pull requests get a preview, and how many are kept."
					>
						<SwitchField
							control={form.control}
							name="enabled"
							label="Enable preview deployments"
							hint="Every pull request gets its own deployment and URL."
						/>
						<TextField
							control={form.control}
							name="limit"
							label="Preview limit"
							inputMode="numeric"
							mono
							hint="The most previews kept at once."
						/>
						<FieldBlock
							control={form.control}
							name="labels"
							label="Preview labels"
							optional
							wrapControl={false}
							hint="Only pull requests with one of these labels get a preview. Empty means every pull request."
							addon={(field) => (
								<Button
									type="button"
									variant="outline"
									size="lg"
									disabled={!label.trim()}
									onClick={() => addLabel(field.value ?? [], field.onChange)}
								>
									Add
								</Button>
							)}
						>
							{(field) => (
								<div className="flex min-w-0 flex-col gap-2">
									<FormControl>
										<Input
											ref={field.ref}
											name={field.name}
											value={label}
											onBlur={field.onBlur}
											onChange={(event) => setLabel(event.target.value)}
											onKeyDown={(event) => {
												if (event.key !== "Enter") return;
												event.preventDefault();
												addLabel(field.value ?? [], field.onChange);
											}}
											placeholder="needs-review"
											autoComplete="off"
											spellCheck={false}
										/>
									</FormControl>
									{(field.value ?? []).length > 0 ? (
										<ul
											className="flex flex-wrap gap-1.5"
											aria-label="Preview labels"
										>
											{(field.value ?? []).map((name, index) => (
												<li key={`${name}-${index}`}>
													<Badge variant="secondary" className="gap-1 pr-0.5">
														{name}
														<button
															type="button"
															aria-label={`Remove ${name}`}
															onClick={() =>
																field.onChange(
																	(field.value ?? []).filter(
																		(_, at) => at !== index,
																	),
																)
															}
															className="grid size-4 place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
														>
															<CloseIcon className="size-3" />
														</button>
													</Badge>
												</li>
											))}
										</ul>
									) : null}
								</div>
							)}
						</FieldBlock>
						<SwitchField
							control={form.control}
							name="requireCollaboratorPermissions"
							label="Require collaborator permissions"
							hint="Only pull requests from people with admin, maintain or write access get a preview."
						/>
					</FormGroup>
					<FormGroup
						title="Domain"
						description={
							isSslipHost(wildcard ?? "")
								? "sslip.io is HTTP only: HTTPS and certificate options have no effect."
								: "Each preview gets a host under the wildcard domain."
						}
					>
						<TextField
							control={form.control}
							name="wildcard"
							label="Wildcard domain"
							mono
							placeholder="*.sslip.io"
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="path"
								label="Preview path"
								mono
								placeholder="/"
							/>
							<TextField
								control={form.control}
								name="port"
								label="Port"
								inputMode="numeric"
								mono
								placeholder="3000"
							/>
						</FieldRow>
						<SwitchField
							control={form.control}
							name="https"
							label="HTTPS"
							hint="Serve previews over TLS."
						/>
						{https ? (
							<ChoiceField
								control={form.control}
								name="certificateType"
								label="Certificate provider"
								options={CERTIFICATES}
							/>
						) : null}
						{https && certificateType === "custom" ? (
							<TextField
								control={form.control}
								name="customCertResolver"
								label={RESOLVER_NAME_LABEL}
								mono
								placeholder={RESOLVER_NAME_PLACEHOLDER}
							/>
						) : null}
					</FormGroup>
					{readEnv ? (
						<FormGroup
							title="Environment"
							description="Set on every preview deployment."
						>
							<EnvField
								control={form.control}
								name="env"
								label="Environment variables"
								optional
								placeholder={"NODE_ENV=production\nPORT=3000"}
							/>
							{dockerfile ? (
								<>
									<EnvField
										control={form.control}
										name="buildArgs"
										label="Build-time arguments"
										optional
										placeholder="NPM_TOKEN=xyz"
										hint={
											<>
												Arguments are available only at build-time. See{" "}
												<a
													className={NOTE_LINK}
													href="https://docs.docker.com/build/building/variables/"
													target="_blank"
													rel="noopener noreferrer"
												>
													Docker build variables
												</a>
												.
											</>
										}
									/>
									<EnvField
										control={form.control}
										name="buildSecrets"
										label="Build-time secrets"
										optional
										placeholder="NPM_TOKEN=xyz"
										hint={
											<>
												For sensitive values; available only at build-time. See{" "}
												<a
													className={NOTE_LINK}
													href="https://docs.docker.com/build/building/secrets/"
													target="_blank"
													rel="noopener noreferrer"
												>
													Docker build secrets
												</a>
												.
											</>
										}
									/>
								</>
							) : null}
						</FormGroup>
					) : null}
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={false}
					submitLabel="Save"
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
