"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Form } from "@/components/ui/form";
import {
	FieldRow,
	FormBar,
	FormBody,
	FormDisclosure,
	FormGroup,
	TestConnection,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type GitlabFormValues,
	gitlabCreateFields,
	gitlabDefaults,
	gitlabSchema,
	gitlabUpdateFields,
} from "@/lib/git-provider-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import { useAuthorizeAfterSave } from "../authorize";
import {
	GIT_LIST,
	NOTE_LINK,
	ProviderSteps,
	RedirectUriField,
	useProviderSave,
} from "../provider-form-kit";

const FORM_ID = "gitlab-provider-form";

/** Connect a GitLab account (then authorize it on GitLab), or edit one. */
export function GitlabProviderForm({
	gitProviderId,
	stored,
}: {
	gitProviderId?: Id<"gitProviders">;
	stored?: GitlabFormValues;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !gitProviderId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<GitlabFormValues>({
		defaultValues: stored ?? gitlabDefaults(),
		resolver: standardSchemaResolver(gitlabSchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const [internal, setInternal] = useState(() => !!stored?.internalUrl);
	const gitlabUrl = useWatch({ control: form.control, name: "gitlabUrl" });
	const groupName = useWatch({ control: form.control, name: "groupName" });

	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const create = useAction(api.sources.gitlab.create);
	const update = useAction(api.sources.gitlab.update);
	const beginAuthorize = useMutation(api.sources.gitlab.beginAuthorize);
	const runTestConnection = useAction(api.sources.gitlab.testConnection);
	const authorizeAfterSave = useAuthorizeAfterSave("GitLab");

	const connect = useProviderSave("Couldn't connect GitLab");
	const save = useFormSave<GitlabFormValues>({
		save: async (values) => {
			if (!gitProviderId) return;
			await update({ gitProviderId, ...gitlabUpdateFields(values) });
		},
		success: "GitLab account saved",
		failure: "Couldn't save the GitLab account",
		onSaved: () => router.push(GIT_LIST),
	});
	const submit = (values: GitlabFormValues) =>
		creating
			? connect.run(async () => {
					const id = await create({
						organizationId: active.id,
						...gitlabCreateFields(values),
					});
					await authorizeAfterSave(() => beginAuthorize({ gitProviderId: id }));
				})
			: save.submit(values);

	const onInvalid = (errors: { internalUrl?: unknown }) => {
		if (errors.internalUrl && !internal) setInternal(true);
	};

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(submit, onInvalid)}
			>
				<FormBody>
					<FormGroup
						title="Account"
						description="Its name here, the GitLab it is on and the groups to list."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Work GitLab"
							autoFocus={focusFirst}
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="gitlabUrl"
								label="GitLab URL"
								placeholder="https://gitlab.com"
								mono
								hint="Change it only for a self-managed GitLab."
							/>
							<TextField
								control={form.control}
								name="groupName"
								label="Groups"
								optional
								placeholder="my-org, my-team"
								mono
								hint="Group slugs, comma-separated, for group repositories."
							/>
						</FieldRow>
						{creating ? null : (
							<TestConnection
								values={groupName}
								run={async () => {
									const message = await runTestConnection({
										gitProviderId,
										groupName: form.getValues("groupName") || undefined,
									});
									return String(message);
								}}
							/>
						)}
					</FormGroup>

					{creating ? (
						<FormGroup
							title="GitLab application"
							description="Panara Cloud signs in to GitLab through an application you add there."
						>
							<ProviderSteps>
								<li>
									In GitLab, open{" "}
									<a
										href={`${gitlabUrl}/-/profile/applications`}
										target="_blank"
										rel="noreferrer"
										className={NOTE_LINK}
									>
										User settings, Applications
									</a>{" "}
									and add an application named Panara Cloud.
								</li>
								<li>Give it the redirect URI below.</li>
								<li>Tick the scopes api, read_user and read_repository.</li>
								<li>Copy the application ID and secret back here.</li>
							</ProviderSteps>
							<RedirectUriField provider="gitlab" />
							<FieldRow>
								<TextField
									control={form.control}
									name="applicationId"
									label="Application ID"
									mono
								/>
								<TextField
									control={form.control}
									name="applicationSecret"
									label="Application secret"
									type="password"
									hint="Stored encrypted; it is never shown again."
								/>
							</FieldRow>
						</FormGroup>
					) : null}

					<FormDisclosure
						title="Internal network"
						summary="Only when GitLab runs on this server."
						open={internal}
						onOpenChange={setInternal}
					>
						<TextField
							control={form.control}
							name="internalUrl"
							label="Internal URL"
							optional
							placeholder="http://gitlab:80"
							mono
							hint="How the panel reaches GitLab on the internal network. It works once the instance administrator adds this host to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS."
						/>
					</FormDisclosure>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Connect GitLab" : "Save"}
					cancelHref={GIT_LIST}
					saving={creating ? connect.saving : save.saving}
					error={creating ? connect.error : save.error}
				/>
			</form>
		</Form>
	);
}
