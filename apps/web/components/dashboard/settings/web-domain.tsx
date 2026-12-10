"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { AlertBlock } from "@/components/shared/alert-block";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	ChoiceField,
	SectionActions,
	SwitchField,
	TextField,
} from "@/components/ui-kit/form";
import { CopyButton } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import {
	type CertificateType,
	type PanelDomainValues,
	panelDomainInput,
	panelDomainSchema,
	panelDomainValues,
} from "@/lib/panel-domain-form";

/** Saving a domain here routes it to the panel and nothing more. Sign-in, the
    browser's connection to Convex, the live endpoint and the links in emails
    keep the address the installer set until it is run again on the server,
    so this shows the command for that while the two disagree. */
const PanelAddressNotice = ({
	address,
	host,
	customCertificate,
}: {
	address:
		| { siteUrl: string; pending: "domain" | "ip" | null; command?: string }
		| undefined;
	host: string | undefined;
	customCertificate: boolean;
}) => {
	if (!address?.pending || !address.command) return null;
	return (
		<AlertBlock type="warning">
			{address.pending === "domain"
				? `${host} is routed to the panel, but the panel itself still runs on ${address.siteUrl}: sign-in, the browser's connection to the backend, terminals and logs, and the links in emails use that address. To move them to ${host}, point the domain at this server and run this on it:`
				: `No domain is set here, but the panel still runs on ${address.siteUrl}. To serve it on the server's IP address again, run this on the server:`}
			<span className="mt-2 flex items-start gap-2">
				<code className="min-w-0 flex-1 rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all">
					{address.command}
				</code>
				<CopyButton value={address.command} label="Command" />
			</span>
			{address.pending === "domain" && customCertificate
				? "\nThe installer sets up a Let's Encrypt certificate. To keep your own certificate, choose Custom here again and save after it has run."
				: null}
		</AlertBlock>
	);
};

const CERTIFICATES: { value: CertificateType; label: string }[] = [
	{ value: "none", label: "None" },
	{ value: "letsencrypt", label: "Let's Encrypt" },
];

/** The panel's domain, Let's Encrypt email and HTTPS: Settings → Domain and
    the first-run panel setup. */
export const PanelDomainForm = ({
	suggestHttps = false,
}: {
	/** While no domain is saved, start with HTTPS through Let's Encrypt on. */
	suggestHttps?: boolean;
}) => {
	const data = useQuery(api.infra.webServer.get);
	const assignDomain = useMutation(api.infra.webServer.assignDomain);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const stored = useMemo(
		() => (data ? panelDomainValues(data, suggestHttps) : null),
		[data, suggestHttps],
	);

	const form = useForm<PanelDomainValues>({
		defaultValues: stored ?? panelDomainValues({}, false),
		resolver: standardSchemaResolver(panelDomainSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	// The saved settings replace the values only while nothing is typed.
	const seen = useRef<PanelDomainValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const [domain, https, certificateType, letsEncryptEmail] = useWatch({
		control: form.control,
		name: ["domain", "https", "certificateType", "letsEncryptEmail"],
	});
	const host = data?.host || "";
	const certificates =
		certificateType === "custom"
			? [...CERTIFICATES, { value: "custom" as const, label: "Custom" }]
			: CERTIFICATES;

	const onSubmit = async () => {
		const parsed = panelDomainSchema.parse(form.getValues());
		setSaving(true);
		setError(null);
		try {
			await assignDomain(panelDomainInput(parsed));
			form.reset(form.getValues());
			toast.success("Domain saved");
		} catch (caught) {
			const message = errorMessage(caught);
			setError(message);
			toast.error("Couldn't save the domain", { description: message });
		} finally {
			setSaving(false);
		}
	};

	return (
		<Form {...form}>
			<form
				method="post"
				noValidate
				onSubmit={form.handleSubmit(onSubmit)}
				className="flex flex-col gap-5"
			>
				<TextField
					control={form.control}
					name="domain"
					label="Domain"
					optional
					placeholder="panel.example.com"
					hint={
						(domain || "") !== host
							? "After changing the domain, update your GitHub Apps so auto-deploys and preview deployments keep working."
							: "Empty serves the panel on the server's IP address."
					}
				/>
				<SwitchField
					control={form.control}
					name="https"
					label="HTTPS"
					hint="Provisions a TLS certificate for the domain."
				/>
				{https ? (
					<ChoiceField
						control={form.control}
						name="certificateType"
						label="Certificate provider"
						options={certificates}
						onChange={() => form.clearErrors("letsEncryptEmail")}
					/>
				) : null}
				{https && certificateType === "letsencrypt" ? (
					<TextField
						control={form.control}
						name="letsEncryptEmail"
						label="Let's Encrypt email"
						inputMode="email"
						placeholder="you@example.com"
						hint="Let's Encrypt writes here about certificates that are about to expire."
					/>
				) : null}
				{https &&
				certificateType === "letsencrypt" &&
				(letsEncryptEmail || "") !== (data?.letsEncryptEmail || "") ? (
					<AlertBlock type="info">
						A new Let's Encrypt email restarts Traefik once if it has not
						registered with Let's Encrypt yet: applications will not answer for
						a few seconds. Once registered, Traefik keeps the address it
						registered with and is not restarted.
					</AlertBlock>
				) : null}
				<PanelAddressNotice
					address={data?.panelAddress}
					host={data?.host}
					customCertificate={data?.certificateType === "custom"}
				/>
				<SectionActions error={error}>
					<Button
						size="sm"
						isLoading={saving}
						disabledReason={form.formState.isDirty ? undefined : "No changes"}
						type="submit"
					>
						Save
					</Button>
				</SectionActions>
			</form>
		</Form>
	);
};
