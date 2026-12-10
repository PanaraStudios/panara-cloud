"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction } from "convex/react";
import { useEffect, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Form } from "@/components/ui/form";
import {
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	TestConnection,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type BitbucketFormValues,
	bitbucketCreateFields,
	bitbucketDefaults,
	bitbucketSchema,
	bitbucketTestFields,
	bitbucketUpdateFields,
} from "@/lib/git-provider-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import { GIT_LIST, NOTE_LINK, ProviderSteps } from "../provider-form-kit";

const FORM_ID = "bitbucket-provider-form";

/** Connect a Bitbucket account with an API token, or edit one. */
export function BitbucketProviderForm({
	gitProviderId,
	stored,
	needsApiToken = false,
}: {
	gitProviderId?: Id<"gitProviders">;
	stored?: BitbucketFormValues;
	/** Saved with an app password, which Bitbucket no longer accepts. */
	needsApiToken?: boolean;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !gitProviderId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<BitbucketFormValues>({
		defaultValues: stored ?? bitbucketDefaults(),
		resolver: standardSchemaResolver(
			bitbucketSchema(creating || needsApiToken),
		),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const create = useAction(api.sources.bitbucket.create);
	const update = useAction(api.sources.bitbucket.update);
	const runTestConnection = useAction(api.sources.bitbucket.testConnection);

	const save = useFormSave<BitbucketFormValues>({
		save: async (values) => {
			if (gitProviderId) {
				await update({ gitProviderId, ...bitbucketUpdateFields(values) });
			} else {
				await create({
					organizationId: active.id,
					...bitbucketCreateFields(values),
				});
			}
		},
		success: creating ? "Bitbucket connected" : "Bitbucket account saved",
		failure: creating
			? "Couldn't connect Bitbucket"
			: "Couldn't save the Bitbucket account",
		onSaved: () => router.push(GIT_LIST),
	});

	const tested = useWatch({
		control: form.control,
		name: ["username", "email", "workspaceName", "apiToken"],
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
						title="Account"
						description="Panara Cloud reads your repositories with an Atlassian API token."
					>
						{creating ? (
							<ProviderSteps>
								<li>
									In{" "}
									<a
										href="https://id.atlassian.com/manage-profile/security/api-tokens"
										target="_blank"
										rel="noreferrer"
										className={NOTE_LINK}
									>
										Atlassian account, API tokens
									</a>
									, create an API token with scopes for the Bitbucket product.
								</li>
								<li>
									Select the scopes read:repository, read:pullrequest,
									read:webhook, read:workspace and write:webhook.
								</li>
								<li>Enter your username, email and the token here.</li>
							</ProviderSteps>
						) : null}
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Team Bitbucket"
							autoFocus={focusFirst}
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="username"
								label="Username"
								autoComplete="username"
							/>
							<TextField
								control={form.control}
								name="email"
								label="Email"
								placeholder="you@example.com"
								autoComplete="email"
								hint="The email of your Atlassian account."
							/>
						</FieldRow>
						<FieldRow>
							<TextField
								control={form.control}
								name="apiToken"
								label="API token"
								type="password"
								placeholder={creating || needsApiToken ? "" : "Saved"}
								hint={
									creating
										? "Stored encrypted; it is never shown again."
										: needsApiToken
											? "Bitbucket no longer accepts the app password saved here. Enter an API token."
											: "Leave it empty to keep the saved token."
								}
							/>
							<TextField
								control={form.control}
								name="workspaceName"
								label="Workspace"
								optional
								placeholder="my-team"
								mono
								hint="For a team or organization account."
							/>
						</FieldRow>
						{creating ? null : (
							<TestConnection
								values={tested}
								run={async () =>
									String(
										await runTestConnection({
											gitProviderId,
											...bitbucketTestFields(form.getValues()),
										}),
									)
								}
							/>
						)}
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Connect Bitbucket" : "Save"}
					cancelHref={GIT_LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
