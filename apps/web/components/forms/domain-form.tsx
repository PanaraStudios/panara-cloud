"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { type FieldPath, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import {
	COMPOSE_REDEPLOY_HINT,
	COMPOSE_REDEPLOY_TOAST,
} from "@/components/dashboard/application/domains/redeploy-hint";
import { useComposeServices } from "@/components/dashboard/database/backups/use-compose-services";
import { ComposeServiceField } from "@/components/forms/compose-service-field";
import { InternetIcon } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Form, FormControl } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	ChoiceField,
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormDisclosure,
	FormGroup,
	FormSkeleton,
	SwitchField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { GenerateIcon, RemoveIcon } from "@/components/ui-kit/form-icons";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import {
	CUSTOM_RESOLVER_OPTION,
	RESOLVER_NAME_LABEL,
	RESOLVER_NAME_PLACEHOLDER,
} from "@/lib/certificate-label";
import {
	ADVANCED_FIELDS,
	addMiddleware,
	type CertificateType,
	type DomainFormValues,
	type DomainOwnerKind,
	domainDefaults,
	domainFields,
	domainSchema,
	domainValues,
	hasAdvancedRouting,
	isSslipHost,
} from "@/lib/domain-form";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";

const FORM_ID = "domain-form";

const NOTE_LINK = "font-medium text-link underline-offset-4 hover:underline";

const CERTIFICATES = [
	{ value: "letsencrypt", label: "Let's Encrypt" },
	{ value: "none", label: "None" },
	{ value: "custom", label: CUSTOM_RESOLVER_OPTION },
] as const satisfies readonly { value: CertificateType; label: string }[];

function certificateHint(value: CertificateType | "") {
	if (value === "letsencrypt")
		return "Issues and renews a certificate for this host.";
	if (value === "custom")
		return "Uses a Traefik certificate resolver from your static configuration.";
	if (value === "none")
		return (
			<>
				Uses a certificate from{" "}
				<Link href="/settings/certificates" className={NOTE_LINK}>
					Certificates
				</Link>{" "}
				whose name matches this host.
			</>
		);
	return undefined;
}

/** Create or edit one domain of an application or a compose stack
    (`settings/domains/new`, `settings/domains/<id>`). */
export function DomainForm({
	id,
	type,
	domainId,
	backHref,
}: {
	id: string;
	type: DomainOwnerKind;
	domainId?: string;
	/** The list of domains: Cancel and a save go back to it. */
	backHref: string;
}) {
	const domain = useQuery(
		api.infra.domains.get,
		domainId ? { domainId: domainId as Id<"domains"> } : "skip",
	);
	if (domainId && domain === undefined) return <FormSkeleton groups={2} />;
	if (domainId && domain === null) {
		return (
			<NotFoundState
				icon={InternetIcon}
				noun="domain"
				backHref={backHref}
				backLabel="Back to domains"
			/>
		);
	}
	return (
		<DomainFields
			id={id}
			type={type}
			domainId={domainId}
			stored={domain ?? null}
			backHref={backHref}
		/>
	);
}

function DomainFields({
	id,
	type,
	domainId,
	stored,
	backHref,
}: {
	id: string;
	type: DomainOwnerKind;
	domainId?: string;
	stored: (Parameters<typeof domainValues>[0] & { enabled?: boolean }) | null;
	backHref: string;
}) {
	const router = useRouter();
	const creating = !domainId;
	const owner = { kind: type, id };
	const initial = stored ? domainValues(stored, type) : domainDefaults(type);
	const form = useForm<DomainFormValues>({
		defaultValues: initial,
		resolver: standardSchemaResolver(domainSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const [advanced, setAdvanced] = useState(() => hasAdvancedRouting(initial));
	const focusFirst = useFirstFieldFocus(creating);

	// A live update of the stored domain is taken in only while nothing
	// has been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(domainValues(stored, type));
	}, [stored, type, form]);

	const https = useWatch({ control: form.control, name: "https" });
	const host = useWatch({ control: form.control, name: "host" });
	const certificateType = useWatch({
		control: form.control,
		name: "certificateType",
	});
	const useCustomEntrypoint = useWatch({
		control: form.control,
		name: "useCustomEntrypoint",
	});
	const sslip = isSslipHost(host ?? "");

	const serverIp = useQuery(
		api.infra.domains.serverIp,
		id ? { owner } : "skip",
	);
	const canGenerateSslip = serverIp === undefined || !!serverIp;
	const generateTestHost = useMutation(api.infra.domains.generateTestHost);
	const [generating, setGenerating] = useState(false);

	const services = useComposeServices(
		type === "compose" ? id : undefined,
		type === "compose",
		{ autoLoad: false },
	);

	const createDomain = useMutation(api.infra.domains.create);
	const updateDomain = useMutation(api.infra.domains.update);
	const save = useFormSave<DomainFormValues>({
		save: async (values) => {
			const fields = domainFields(values);
			if (domainId) {
				await updateDomain({
					domainId: domainId as Id<"domains">,
					...fields,
					enabled: stored?.enabled,
				});
			} else {
				await createDomain({ owner, ...fields });
			}
		},
		success: (values) => ({
			title: creating ? "Domain added" : "Domain saved",
			description:
				values.domainType === "compose" ? COMPOSE_REDEPLOY_TOAST : undefined,
		}),
		failure: creating ? "Couldn't add the domain" : "Couldn't save the domain",
		onSaved: () => router.push(backHref),
	});

	// The first error may sit under "Advanced": open it, then focus there.
	const onInvalid = (
		errors: Partial<Record<keyof DomainFormValues, unknown>>,
	) => {
		const first = (Object.keys(errors) as (keyof DomainFormValues)[])[0];
		if (!first) return;
		const inAdvanced = (ADVANCED_FIELDS as readonly string[]).includes(first);
		if (inAdvanced && !advanced) {
			setAdvanced(true);
			setTimeout(() => form.setFocus(first as FieldPath<DomainFormValues>), 60);
		}
	};

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				className="max-sm:[&_button[data-slot=button]]:min-h-9 max-sm:[&_[role=switch]]:after:-inset-y-2.5"
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit, onInvalid)}
			>
				<FormBody>
					<FormGroup
						title="Domain"
						description={
							type === "compose"
								? `The hostname, the service it reaches and its port. ${COMPOSE_REDEPLOY_HINT}`
								: "The hostname people visit and the port the app listens on."
						}
					>
						{type === "compose" ? (
							<ComposeServiceField
								control={form.control}
								name="serviceName"
								services={services.services}
								loading={services.isLoading}
								error={services.error?.message ?? null}
								onLoad={(from) => void services.load(from)}
								allowManual
							/>
						) : null}
						<FieldRow>
							<TextField
								control={form.control}
								name="host"
								label="Host"
								placeholder="app.example.com"
								mono
								autoFocus={focusFirst && type !== "compose"}
								hint={
									!canGenerateSslip && sslip ? (
										<>
											sslip.io hosts need the server's IP address.{" "}
											<Link href="/settings/server" className={NOTE_LINK}>
												Set the server IP
											</Link>
										</>
									) : (
										"Point its DNS at this server, or generate an sslip.io host to try it."
									)
								}
								addon={(field) => (
									<Button
										type="button"
										variant="outline"
										size="icon-lg"
										aria-label="Generate an sslip.io host"
										title="Generate an sslip.io host"
										isLoading={generating}
										onClick={async () => {
											setGenerating(true);
											try {
												field.onChange(await generateTestHost({ owner }));
												// sslip.io hosts can't get a certificate.
												if (creating) {
													form.setValue("https", false);
													form.setValue("certificateType", "");
												}
											} catch (error) {
												toast.error(errorMessage(error));
											} finally {
												setGenerating(false);
											}
										}}
									>
										<GenerateIcon />
									</Button>
								)}
							/>
							<TextField
								control={form.control}
								name="port"
								label="Container port"
								optional
								inputMode="numeric"
								placeholder="3000"
								hint="The port the app listens on inside its container. Empty means 3000."
							/>
						</FieldRow>
						<SwitchField
							control={form.control}
							name="https"
							label="HTTPS"
							hint={
								sslip
									? "sslip.io is HTTP only: HTTPS and certificate options have no effect."
									: "Serve this host over TLS."
							}
						/>
						{https ? (
							<ChoiceField
								control={form.control}
								name="certificateType"
								label="Certificate"
								options={CERTIFICATES}
								hint={certificateHint}
								onChange={(value) => {
									if (value !== "custom")
										form.setValue("customCertResolver", "");
								}}
							/>
						) : null}
						{https && certificateType === "custom" ? (
							<FieldRow>
								<TextField
									control={form.control}
									name="customCertResolver"
									label={RESOLVER_NAME_LABEL}
									placeholder={RESOLVER_NAME_PLACEHOLDER}
									mono
									hint="The resolver's name, not certificate or key content. For a pasted certificate, choose None."
								/>
							</FieldRow>
						) : null}
					</FormGroup>

					<FormDisclosure
						title="Advanced routing"
						summary="Path, internal path, strip path, entrypoint and middlewares."
						open={advanced}
						onOpenChange={setAdvanced}
					>
						<FieldRow>
							<TextField
								control={form.control}
								name="path"
								label="Path"
								optional
								placeholder="/"
								mono
								hint="Only requests under this path reach the service."
							/>
							<TextField
								control={form.control}
								name="internalPath"
								label="Internal path"
								optional
								placeholder="/"
								mono
								hint="The path the container expects."
							/>
						</FieldRow>
						<SwitchField
							control={form.control}
							name="stripPath"
							label="Strip path"
							hint="Remove the public path before forwarding the request."
						/>
						<SwitchField
							control={form.control}
							name="useCustomEntrypoint"
							label="Custom entrypoint"
							hint="Route through a named Traefik entrypoint instead of web and websecure."
							onChange={(checked) => {
								if (!checked) form.setValue("customEntrypoint", "");
							}}
						/>
						{useCustomEntrypoint ? (
							<FieldRow>
								<TextField
									control={form.control}
									name="customEntrypoint"
									label="Entrypoint name"
									placeholder="websecure"
									mono
								/>
							</FieldRow>
						) : null}
						<FieldRow>
							<MiddlewaresField form={form} />
						</FieldRow>
					</FormDisclosure>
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

/** Names of Traefik middlewares: type one, Enter or Add puts it in the
    list; each listed name has its own remove button. */
function MiddlewaresField({
	form,
}: {
	form: ReturnType<typeof useForm<DomainFormValues>>;
}) {
	const [draft, setDraft] = useState("");
	const add = (list: string[], onChange: (next: string[]) => void) => {
		const next = addMiddleware(list, draft);
		if (!next) return;
		onChange(next);
		setDraft("");
	};
	return (
		<FieldBlock
			control={form.control}
			name="middlewares"
			label="Middlewares"
			optional
			wide
			wrapControl={false}
			hint="Names of middlewares defined in your Traefik configuration, such as rate-limit@file."
			addon={(field) => (
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={!draft.trim()}
					onClick={() => add(field.value ?? [], field.onChange)}
				>
					Add
				</Button>
			)}
		>
			{(field) => (
				<div className="flex min-w-0 flex-col gap-2">
					<FormControl>
						<Input
							ref={field.ref}
							name={field.name}
							value={draft}
							onBlur={field.onBlur}
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								add(field.value ?? [], field.onChange);
							}}
							placeholder="rate-limit@file"
							autoComplete="off"
							spellCheck={false}
							className="font-mono text-[13px] md:text-[13px]"
						/>
					</FormControl>
					{(field.value ?? []).length > 0 ? (
						<ul className="flex flex-wrap gap-1.5" aria-label="Middlewares">
							{(field.value ?? []).map((name) => (
								<li key={name}>
									<Badge
										variant="secondary"
										className="gap-1 pr-0.5 font-mono text-[12px]"
									>
										{name}
										<button
											type="button"
											aria-label={`Remove ${name}`}
											onClick={() =>
												field.onChange(
													(field.value ?? []).filter((item) => item !== name),
												)
											}
											className="grid size-4 place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
										>
											<RemoveIcon className="size-3" />
										</button>
									</Badge>
								</li>
							))}
						</ul>
					) : null}
				</div>
			)}
		</FieldBlock>
	);
}
