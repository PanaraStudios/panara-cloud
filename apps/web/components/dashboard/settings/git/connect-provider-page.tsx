"use client";

import { useId } from "react";
import { ChoicePicker } from "@/components/ui/choice-picker";
import { Label } from "@/components/ui/label";
import { FormPageHeader } from "@/components/ui-kit/form";
import { useRouter, useSearchParams } from "@/lib/router";
import { BitbucketProviderForm } from "./bitbucket/bitbucket-provider-form";
import { GiteaProviderForm } from "./gitea/gitea-provider-form";
import { AddGithubProvider } from "./github/add-github-provider";
import { GitlabProviderForm } from "./gitlab/gitlab-provider-form";

// The picker draws each host's logo from its label (lib/option-icons).
const PROVIDERS = [
	{ value: "github", label: "GitHub" },
	{ value: "gitlab", label: "GitLab" },
	{ value: "gitea", label: "Gitea" },
	{ value: "bitbucket", label: "Bitbucket" },
] as const;

type ProviderId = (typeof PROVIDERS)[number]["value"];

/** Settings › Git › Connect provider: pick a host, then its form. */
export function ConnectProviderPage() {
	const router = useRouter();
	const params = useSearchParams();
	const labelId = useId();
	const current: ProviderId =
		PROVIDERS.find((p) => p.value === params.get("provider"))?.value ??
		"github";
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref="/settings/git"
				backLabel="Git"
				title="Connect provider"
				description="Where your repositories are. Panara Cloud deploys from them and can deploy on every push."
			/>
			<div className="flex min-w-0 flex-col gap-2">
				<Label id={labelId}>Provider</Label>
				<ChoicePicker
					aria-labelledby={labelId}
					value={current}
					options={PROVIDERS}
					onValueChange={(next) =>
						router.replace(`/settings/git/new?provider=${next}`)
					}
				/>
			</div>
			{current === "github" && <AddGithubProvider />}
			{current === "gitlab" && <GitlabProviderForm />}
			{current === "gitea" && <GiteaProviderForm />}
			{current === "bitbucket" && <BitbucketProviderForm />}
		</div>
	);
}
