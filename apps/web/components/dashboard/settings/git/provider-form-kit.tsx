"use client";

import { api } from "@panara-cloud/backend/api";
import { useQuery } from "convex/react";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { CopyButton } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";

/* What the GitLab, Gitea and Bitbucket account forms share. */

export const GIT_LIST = "/settings/git";

export const NOTE_LINK =
	"font-medium text-link underline-offset-4 hover:underline";

/** The steps on the provider's side, before its fields. */
export function ProviderSteps({ children }: { children: React.ReactNode }) {
	return (
		<ol className="flex list-decimal flex-col gap-1 pl-5 text-[13px] text-muted-foreground leading-snug marker:text-muted-foreground">
			{children}
		</ol>
	);
}

/** The callback the provider's OAuth application must name, to copy. */
export function RedirectUriField({
	provider,
}: {
	provider: "gitlab" | "gitea";
}) {
	const { active } = useOrganization();
	const callbacks = useQuery(api.sources.providers.callbacks, {
		organizationId: active.id,
	});
	const value = callbacks?.[provider] ?? "";
	const id = useId();
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<Label htmlFor={id}>Redirect URI</Label>
			<InputGroup>
				<InputGroupInput
					id={id}
					readOnly
					value={value}
					placeholder="Loading…"
					onFocus={(event) => event.currentTarget.select()}
					className="font-mono text-[13px]"
				/>
				<InputGroupAddon align="inline-end">
					<CopyButton value={value} label="redirect URI" />
				</InputGroupAddon>
			</InputGroup>
			<p className="text-[13px] text-muted-foreground leading-snug">
				Paste it into the application as its redirect URI.
			</p>
		</div>
	);
}

/** Saving a provider whose success leaves the form (to authorize it, or to
    the list): the busy flag and the error the save bar shows. `save` throws
    to fail. */
export function useProviderSave(failure: string) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async (save: () => Promise<void>) => {
		setSaving(true);
		setError(null);
		try {
			await save();
		} catch (caught) {
			const message = errorMessage(caught);
			setError(message);
			toast.error(failure, { description: message });
		} finally {
			setSaving(false);
		}
	};
	return { saving, error, run };
}
