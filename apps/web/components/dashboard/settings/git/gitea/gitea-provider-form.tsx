"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { ExternalLinkIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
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
import { errorMessage } from "@/lib/auth/errors";
import {
	type GiteaFormValues,
	giteaCreateFields,
	giteaDefaults,
	giteaSchema,
	giteaUpdateFields,
} from "@/lib/git-provider-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import { goToAuthorization, useAuthorizeAfterSave } from "../authorize";
import {
	GIT_LIST,
	NOTE_LINK,
	ProviderSteps,
	RedirectUriField,
	useProviderSave,
} from "../provider-form-kit";

const FORM_ID = "gitea-provider-form";

/** Connect a Gitea account (then authorize it on Gitea), or edit one. */
export function GiteaProviderForm({
	gitProviderId,
	stored,
}: {
	gitProviderId?: Id<"gitProviders">;
	stored?: GiteaFormValues;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !gitProviderId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<GiteaFormValues>({
		defaultValues: stored ?? giteaDefaults(),
		resolver: standardSchemaResolver(giteaSchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const [internal, setInternal] = useState(() => !!stored?.internalUrl);
	const giteaUrl = useWatch({ control: form.control, name: "giteaUrl" });

	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const create = useAction(api.sources.gitea.create);
	const update = useAction(api.sources.gitea.update);
	const beginAuthorize = useMutation(api.sources.gitea.beginAuthorize);
	const runTestConnection = useAction(api.sources.gitea.testConnection);
	const authorizeAfterSave = useAuthorizeAfterSave("Gitea");

	const authorizeAgain = async () => {
		if (!gitProviderId) return;
		try {
			await goToAuthorization(() => beginAuthorize({ gitProviderId }));
		} catch (error) {
			toast.error("Couldn't open Gitea to authorize", {
				description: errorMessage(error),
			});
		}
	};

	const connect = useProviderSave("Couldn't connect Gitea");
	const save = useFormSave<GiteaFormValues>({
		save: async (values) => {
			if (!gitProviderId) return;
			await update({ gitProviderId, ...giteaUpdateFields(values) });
		},
		success: "Gitea account saved",
		failure: "Couldn't save the Gitea account",
		onSaved: () => router.push(GIT_LIST),
	});
	const submit = (values: GiteaFormValues) =>
		creating
			? connect.run(async () => {
					const id = await create({
						organizationId: active.id,
						...giteaCreateFields(values),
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
						description="Its name here, the Gitea it is on and the organization to list."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Home Gitea"
							autoFocus={focusFirst}
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="giteaUrl"
								label="Gitea URL"
								placeholder="https://gitea.example.com"
								mono
							/>
							<TextField
								control={form.control}
								name="organizationName"
								label="Organization"
								optional
								placeholder="my-organization"
								mono
								hint="Lists the repositories of this Gitea organization."
							/>
						</FieldRow>
					</FormGroup>

					<FormGroup
						title="OAuth application"
						description="Panara Cloud signs in to Gitea through an application you create there."
					>
						{creating ? (
							<>
								<ProviderSteps>
									<li>
										In Gitea, open{" "}
										<a
											href={`${giteaUrl}/user/settings/applications`}
											target="_blank"
											rel="noreferrer"
											className={NOTE_LINK}
										>
											Settings, Applications
										</a>{" "}
										and create an OAuth2 application named Panara Cloud.
									</li>
									<li>Give it the redirect URI below.</li>
									<li>Copy the client ID and secret back here.</li>
								</ProviderSteps>
								<RedirectUriField provider="gitea" />
							</>
						) : null}
						<FieldRow>
							<TextField
								control={form.control}
								name="clientId"
								label="Client ID"
								mono
							/>
							<TextField
								control={form.control}
								name="clientSecret"
								label="Client secret"
								type="password"
								placeholder={creating ? "" : "Saved"}
								hint={
									creating
										? "Stored encrypted; it is never shown again."
										: "Leave it empty to keep the saved secret."
								}
							/>
						</FieldRow>
						{creating ? null : (
							<TestConnection
								values={null}
								run={async () =>
									String(await runTestConnection({ gitProviderId }))
								}
								afterFailure={
									<Button
										type="button"
										variant="outline"
										onClick={() => void authorizeAgain()}
									>
										<ExternalLinkIcon data-icon="inline-start" />
										Authorize on Gitea
									</Button>
								}
							/>
						)}
					</FormGroup>

					<FormDisclosure
						title="Internal network"
						summary="Only when Gitea runs on this server."
						open={internal}
						onOpenChange={setInternal}
					>
						<TextField
							control={form.control}
							name="internalUrl"
							label="Internal URL"
							optional
							placeholder="http://gitea:3000"
							mono
							hint="How the panel reaches Gitea on the internal network. It works once the instance administrator adds this host to PANARA_CLOUD_ALLOWED_INTERNAL_HOSTS."
						/>
					</FormDisclosure>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Connect Gitea" : "Save"}
					cancelHref={GIT_LIST}
					saving={creating ? connect.saving : save.saving}
					error={creating ? connect.error : save.error}
				/>
			</form>
		</Form>
	);
}
