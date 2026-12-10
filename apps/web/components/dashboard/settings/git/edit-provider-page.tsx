"use client";

import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useQuery } from "convex/react";
import { useMemo } from "react";
import { BranchIcon } from "@/components/glyphs";
import { FormPageHeader, FormSkeleton } from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import {
	bitbucketValues,
	giteaValues,
	gitlabValues,
} from "@/lib/git-provider-form";
import { BitbucketProviderForm } from "./bitbucket/bitbucket-provider-form";
import { GiteaProviderForm } from "./gitea/gitea-provider-form";
import { GithubProviderForm } from "./github/github-provider-form";
import { GitlabProviderForm } from "./gitlab/gitlab-provider-form";
import { GIT_LIST } from "./provider-form-kit";

const LABELS = {
	github: "GitHub",
	gitlab: "GitLab",
	gitea: "Gitea",
	bitbucket: "Bitbucket",
} as const;

/** Settings › Git › Edit account (`/settings/git/<id>`), for every
    provider. */
export function EditProviderPage({ id }: { id: string }) {
	const gitProviderId = id as Id<"gitProviders">;
	const provider = useQuery(api.sources.providers.get, { gitProviderId });
	const form = useMemo(() => {
		if (!provider) return null;
		const config = provider.config;
		if (config.type === "github") {
			return (
				<GithubProviderForm
					gitProviderId={gitProviderId}
					stored={{
						name: provider.name,
						githubUrl: config.githubUrl,
						appName: config.appName,
						appId: config.appId,
						installationId: config.installationId,
					}}
				/>
			);
		}
		if (config.type === "gitlab") {
			const stored = gitlabValues({
				name: provider.name,
				gitlabUrl: config.gitlabUrl,
				groupName: config.groupName,
				internalUrl: config.internalUrl,
			});
			return (
				<GitlabProviderForm gitProviderId={gitProviderId} stored={stored} />
			);
		}
		if (config.type === "gitea") {
			const stored = giteaValues({
				name: provider.name,
				giteaUrl: config.giteaUrl,
				organizationName: config.organizationName,
				clientId: config.clientId,
				internalUrl: config.internalUrl,
			});
			return (
				<GiteaProviderForm gitProviderId={gitProviderId} stored={stored} />
			);
		}
		if (config.type === "bitbucket") {
			const stored = bitbucketValues({
				name: provider.name,
				username: config.username,
				email: config.email,
				workspaceName: config.workspaceName,
			});
			return (
				<BitbucketProviderForm
					gitProviderId={gitProviderId}
					stored={stored}
					needsApiToken={provider.needsApiToken}
				/>
			);
		}
		return null;
	}, [provider, gitProviderId]);

	const label = provider ? LABELS[provider.config.type] : "Git";
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={GIT_LIST}
				backLabel="Git"
				title={`Edit ${label} account`}
			/>
			{provider === undefined ? (
				<FormSkeleton groups={2} />
			) : provider === null ? (
				<NotFoundState
					icon={BranchIcon}
					noun="Git account"
					backHref={GIT_LIST}
					backLabel="Back to Git"
					description="It may have been deleted."
				/>
			) : (
				form
			)}
		</div>
	);
}
