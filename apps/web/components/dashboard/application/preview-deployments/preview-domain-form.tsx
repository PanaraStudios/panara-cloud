"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { InternetIcon, RandomIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	ChoiceField,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormSkeleton,
	SwitchField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { CUSTOM_RESOLVER_OPTION } from "@/lib/certificate-label";
import { isSslipHost } from "@/lib/domain-form";
import {
	type PreviewDomainValues,
	previewDomainFields,
	previewDomainSchema,
	previewDomainValues,
} from "@/lib/preview-form";
import { useRouter } from "@/lib/router";

/** The domain of one pull request preview: create it, or change the one it
    has. */
export function PreviewDomainForm({
	previewId,
	backHref,
}: {
	previewId: string;
	/** The previews section: Cancel and a save go back to it. */
	backHref: string;
}) {
	const preview = useQuery(api.applications.previews.get, {
		previewId: previewId as Id<"applicationPreviews">,
	});
	const domainId = preview?.domainId;
	const domain = useQuery(
		api.infra.domains.get,
		domainId ? { domainId } : "skip",
	);
	const stored = useMemo(
		() => (domain ? previewDomainValues(domain) : null),
		[domain],
	);
	if (preview === undefined || (domainId && domain === undefined)) {
		return <FormSkeleton groups={2} />;
	}
	if (preview === null) {
		return (
			<NotFoundState
				icon={InternetIcon}
				noun="preview"
				backHref={backHref}
				backLabel="Back to previews"
			/>
		);
	}
	return (
		<PreviewDomainFields
			previewId={previewId}
			domainId={domain ? domainId : undefined}
			stored={stored}
			backHref={backHref}
		/>
	);
}

const FORM_ID = "preview-domain-form";

function PreviewDomainFields({
	previewId,
	domainId,
	stored,
	backHref,
}: {
	previewId: string;
	domainId?: Id<"domains">;
	stored: PreviewDomainValues | null;
	backHref: string;
}) {
	const router = useRouter();
	const creating = !domainId;
	const owner = { kind: "preview" as const, id: previewId };
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<PreviewDomainValues>({
		defaultValues: stored ?? previewDomainValues(null),
		resolver: standardSchemaResolver(previewDomainSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved domain is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const [host, https] = useWatch({
		control: form.control,
		name: ["host", "https"],
	});
	// A certificate saved as a custom resolver stays choosable; this form
	// doesn't offer it otherwise.
	const certificates = [
		{ value: "none", label: "None" },
		{ value: "letsencrypt", label: "Let's Encrypt" },
		...(stored?.certificateType === "custom"
			? [{ value: "custom", label: CUSTOM_RESOLVER_OPTION } as const]
			: []),
	] as const;

	const generateTestHost = useMutation(api.infra.domains.generateTestHost);
	const [generating, setGenerating] = useState(false);
	const createDomain = useMutation(api.infra.domains.create);
	const updateDomain = useMutation(api.infra.domains.update);
	const save = useFormSave<PreviewDomainValues>({
		save: async (values) => {
			const fields = previewDomainFields(values);
			if (domainId) await updateDomain({ domainId, ...fields });
			else await createDomain({ owner, ...fields });
		},
		success: creating ? "Domain added" : "Domain saved",
		failure: creating ? "Couldn't add the domain" : "Couldn't save the domain",
		onSaved: () => router.push(backHref),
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
						title="Domain"
						description={
							creating
								? "Route a hostname to the preview."
								: "Change how this hostname routes to the preview."
						}
					>
						<TextField
							control={form.control}
							name="host"
							label="Host"
							mono
							placeholder="pr-12.example.com"
							autoFocus={focusFirst}
							hint="Or generate an sslip.io host with the button beside it."
							addon={(field) => (
								<Button
									type="button"
									variant="outline"
									size="icon-lg"
									aria-label="Generate an sslip.io host"
									isLoading={generating}
									onClick={async () => {
										setGenerating(true);
										try {
											field.onChange(await generateTestHost({ owner }));
										} catch (cause) {
											toast.error(errorMessage(cause));
										} finally {
											setGenerating(false);
										}
									}}
								>
									<RandomIcon />
								</Button>
							)}
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="path"
								label="Path"
								optional
								mono
								placeholder="/"
							/>
							<TextField
								control={form.control}
								name="port"
								label="Container port"
								optional
								inputMode="numeric"
								mono
								placeholder="3000"
							/>
						</FieldRow>
					</FormGroup>
					<FormGroup
						title="HTTPS"
						description={
							isSslipHost(host ?? "")
								? "sslip.io is HTTP only: HTTPS and certificate options have no effect."
								: "A certificate for the host, when it's served over TLS."
						}
					>
						<SwitchField
							control={form.control}
							name="https"
							label="HTTPS"
							hint="Serve this host over TLS."
						/>
						{https ? (
							<ChoiceField
								control={form.control}
								name="certificateType"
								label="Certificate provider"
								options={certificates}
							/>
						) : null}
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add domain" : "Save"}
					cancelHref={backHref}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
