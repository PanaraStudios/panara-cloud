import { z } from "zod";

/* The GitHub, GitLab, Gitea and Bitbucket account forms without their screens: each
   form's values, its checks, and what create, update and the connection
   test receive. One form creates and edits; a few fields only exist on one
   side because the backend takes them only there (an OAuth application's
   ID and secret are entered when GitLab is connected). */

const URL_MESSAGE = "Enter a full URL, like https://gitlab.example.com";

const fullUrl = (message: string) =>
	z.string().refine((value) => z.url().safeParse(value).success, message);

/** Empty, or a full URL (an internal address the panel reaches). */
const optionalUrl = z
	.string()
	.refine(
		(value) => value === "" || z.url().safeParse(value).success,
		"Enter a full URL, like http://gitlab:80, or leave it empty",
	);

// GitLab

export const DEFAULT_GITLAB_URL = "https://gitlab.com";

export type GitlabFormValues = {
	name: string;
	gitlabUrl: string;
	groupName: string;
	applicationId: string;
	applicationSecret: string;
	internalUrl: string;
};

export type StoredGitlab = {
	name: string;
	gitlabUrl?: string | null;
	groupName?: string | null;
	internalUrl?: string | null;
};

export function gitlabDefaults(): GitlabFormValues {
	return {
		name: "",
		gitlabUrl: DEFAULT_GITLAB_URL,
		groupName: "",
		applicationId: "",
		applicationSecret: "",
		internalUrl: "",
	};
}

export function gitlabValues(stored: StoredGitlab): GitlabFormValues {
	return {
		...gitlabDefaults(),
		name: stored.name,
		gitlabUrl: stored.gitlabUrl || "",
		groupName: stored.groupName || "",
		internalUrl: stored.internalUrl || "",
	};
}

export function gitlabSchema(creating: boolean) {
	return z.object({
		name: z.string().min(1, "Enter a name for the account"),
		gitlabUrl: fullUrl(URL_MESSAGE),
		groupName: z.string(),
		applicationId: creating
			? z.string().min(1, "Enter the application ID from GitLab")
			: z.string(),
		applicationSecret: creating
			? z.string().min(1, "Enter the application secret from GitLab")
			: z.string(),
		internalUrl: optionalUrl,
	});
}

export function gitlabCreateFields(values: GitlabFormValues) {
	return {
		applicationId: values.applicationId || "",
		secret: values.applicationSecret || "",
		groupName: values.groupName || "",
		name: values.name || "",
		gitlabUrl: values.gitlabUrl || DEFAULT_GITLAB_URL,
		internalUrl: values.internalUrl || undefined,
	};
}

export function gitlabUpdateFields(values: GitlabFormValues) {
	return {
		groupName: values.groupName || "",
		name: values.name || "",
		gitlabUrl: values.gitlabUrl || "",
		internalUrl: values.internalUrl,
	};
}

// Gitea

export const DEFAULT_GITEA_URL = "https://gitea.com";

export type GiteaFormValues = {
	name: string;
	giteaUrl: string;
	organizationName: string;
	clientId: string;
	clientSecret: string;
	internalUrl: string;
};

export type StoredGitea = {
	name: string;
	giteaUrl?: string | null;
	organizationName?: string | null;
	clientId?: string | null;
	internalUrl?: string | null;
};

export function giteaDefaults(): GiteaFormValues {
	return {
		name: "",
		giteaUrl: DEFAULT_GITEA_URL,
		organizationName: "",
		clientId: "",
		clientSecret: "",
		internalUrl: "",
	};
}

export function giteaValues(stored: StoredGitea): GiteaFormValues {
	return {
		...giteaDefaults(),
		name: stored.name,
		giteaUrl: stored.giteaUrl || DEFAULT_GITEA_URL,
		organizationName: stored.organizationName || "",
		clientId: stored.clientId || "",
		internalUrl: stored.internalUrl || "",
	};
}

/** Editing, an empty client secret keeps the saved one. */
export function giteaSchema(creating: boolean) {
	return z.object({
		name: z.string().min(1, "Enter a name for the account"),
		giteaUrl: fullUrl("Enter a full URL, like https://gitea.example.com"),
		organizationName: z.string(),
		clientId: z.string().min(1, "Enter the client ID from Gitea"),
		clientSecret: creating
			? z.string().min(1, "Enter the client secret from Gitea")
			: z.string(),
		internalUrl: optionalUrl,
	});
}

export function giteaCreateFields(values: GiteaFormValues) {
	return {
		clientId: values.clientId,
		clientSecret: values.clientSecret,
		name: values.name,
		giteaUrl: values.giteaUrl,
		internalUrl: values.internalUrl || undefined,
		organizationName: values.organizationName || undefined,
	};
}

export function giteaUpdateFields(values: GiteaFormValues) {
	return {
		name: values.name,
		giteaUrl: values.giteaUrl,
		internalUrl: values.internalUrl,
		clientId: values.clientId,
		clientSecret: values.clientSecret || undefined,
		organizationName: values.organizationName,
	};
}

// Bitbucket

export type BitbucketFormValues = {
	name: string;
	username: string;
	email: string;
	apiToken: string;
	workspaceName: string;
};

export type StoredBitbucket = {
	name: string;
	username?: string | null;
	email?: string | null;
	workspaceName?: string | null;
};

export function bitbucketDefaults(): BitbucketFormValues {
	return {
		name: "",
		username: "",
		email: "",
		apiToken: "",
		workspaceName: "",
	};
}

export function bitbucketValues(stored: StoredBitbucket): BitbucketFormValues {
	return {
		...bitbucketDefaults(),
		name: stored.name,
		username: stored.username || "",
		email: stored.email || "",
		workspaceName: stored.workspaceName || "",
	};
}

/** Editing, an empty token keeps the saved one; an account without one
    (saved with an app password) needs it. */
export function bitbucketSchema(tokenRequired: boolean) {
	return z.object({
		name: z.string().min(1, "Enter a name for the account"),
		username: z.string().min(1, "Enter your Bitbucket username"),
		email: z
			.string()
			.refine(
				(value) => z.email().safeParse(value).success,
				"Enter the email of your Atlassian account",
			),
		apiToken: tokenRequired
			? z.string().min(1, "Enter the API token")
			: z.string(),
		workspaceName: z.string(),
	});
}

export function bitbucketCreateFields(values: BitbucketFormValues) {
	return {
		username: values.username,
		apiToken: values.apiToken,
		workspaceName: values.workspaceName || "",
		name: values.name || "",
		email: values.email || "",
	};
}

export function bitbucketUpdateFields(values: BitbucketFormValues) {
	return {
		username: values.username,
		email: values.email || "",
		workspaceName: values.workspaceName || "",
		name: values.name || "",
		apiToken: values.apiToken || undefined,
	};
}

/** The test while editing: the values as typed, empty tokens use the saved. */
export function bitbucketTestFields(values: BitbucketFormValues) {
	return {
		username: values.username ?? "",
		email: values.email ?? "",
		workspaceName: values.workspaceName ?? "",
		apiToken: values.apiToken ?? "",
	};
}

// GitHub: only edited here; it is created through the GitHub App manifest.

export type GithubFormValues = {
	name: string;
	/** The app's page on GitHub, `https://github.com/apps/<slug>`. */
	appName: string;
};

export type StoredGithub = {
	name: string;
	githubUrl: string;
	appName?: string | null;
	appId?: number | null;
	installationId?: string | null;
};

export function githubValues(stored: StoredGithub): GithubFormValues {
	return { name: stored.name, appName: stored.appName || "" };
}

/** The app's address must be on the GitHub the app was created on, as the
    backend requires; checked here so the error is under the field. */
export function githubSchema(githubUrl: string) {
	let origin = "https://github.com";
	try {
		origin = new URL(githubUrl).origin;
	} catch {}
	const message = `Enter the app's page, like ${origin}/apps/my-app`;
	return z.object({
		name: z.string().trim().min(1, "Enter a name for the account"),
		appName: z.string().refine((value) => {
			try {
				const url = new URL(value.trim());
				return (
					url.protocol === "https:" &&
					url.origin === origin &&
					/^\/apps\/[\w.-]+\/?$/.test(url.pathname)
				);
			} catch {
				return false;
			}
		}, message),
	});
}

export function githubUpdateFields(values: GithubFormValues) {
	return { name: values.name.trim(), appName: values.appName.trim() };
}

/** What the form shows but can't change: set when the app was created and
    installed on GitHub. */
export function githubFacts(stored: StoredGithub) {
	return [
		{ label: "GitHub URL", value: stored.githubUrl, mono: true },
		{
			label: "App ID",
			value: stored.appId ? String(stored.appId) : "Unknown",
			mono: !!stored.appId,
		},
		{
			label: "Installation",
			value: stored.installationId
				? `Installed (ID ${stored.installationId})`
				: "Not installed yet",
			mono: false,
		},
	];
}
