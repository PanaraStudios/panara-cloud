"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { Form } from "@/components/ui/form";
import {
	FormBar,
	FormBody,
	FormGroup,
	TestConnection,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	type GithubFormValues,
	githubFacts,
	githubSchema,
	githubUpdateFields,
	githubValues,
	type StoredGithub,
} from "@/lib/git-provider-form";
import { useRouter } from "@/lib/router";
import { cn } from "@/lib/utils";
import { GIT_LIST } from "../provider-form-kit";

const FORM_ID = "github-provider-form";

/** Edit a GitHub account: its name here and its app's page. The GitHub URL,
    the app and its installation were set on GitHub when it was connected,
    so they are facts, not fields. */
export function GithubProviderForm({
	gitProviderId,
	stored,
}: {
	gitProviderId: Id<"gitProviders">;
	stored: StoredGithub;
}) {
	const router = useRouter();
	const values = useMemo(() => githubValues(stored), [stored]);
	const form = useForm<GithubFormValues>({
		defaultValues: values,
		resolver: standardSchemaResolver(githubSchema(stored.githubUrl)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	const seen = useRef(values);
	useEffect(() => {
		if (seen.current === values) return;
		seen.current = values;
		if (!form.formState.isDirty) form.reset(values);
	}, [values, form]);

	const update = useMutation(api.sources.github.update);
	const runTestConnection = useAction(api.sources.github.testConnection);

	const save = useFormSave<GithubFormValues>({
		save: async (next) => {
			await update({ gitProviderId, ...githubUpdateFields(next) });
		},
		success: "GitHub account saved",
		failure: "Couldn't save the GitHub account",
		onSaved: () => router.push(GIT_LIST),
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
						description="Its name here, and the GitHub App it reads your repositories with."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Work GitHub"
						/>
						<TextField
							control={form.control}
							name="appName"
							label="App URL"
							placeholder="https://github.com/apps/my-app"
							mono
							hint="The app's page on GitHub. Renamed the app there? Paste its new address."
						/>
						<TestConnection
							values={null}
							run={async () =>
								String(await runTestConnection({ gitProviderId }))
							}
						/>
					</FormGroup>
					<FormGroup
						title="GitHub App"
						description="Set on GitHub when the account was connected; the app's credentials belong to this instance."
					>
						<dl className="flex min-w-0 flex-col divide-y divide-border text-sm">
							{githubFacts(stored).map((fact) => (
								<div
									key={fact.label}
									className="flex min-w-0 flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:gap-4"
								>
									<dt className="shrink-0 text-muted-foreground sm:w-36">
										{fact.label}
									</dt>
									<dd
										className={cn(
											"min-w-0 break-all",
											fact.mono && "font-mono text-[13px]",
										)}
									>
										{fact.value}
									</dd>
								</div>
							))}
						</dl>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={false}
					submitLabel="Save"
					cancelHref={GIT_LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
