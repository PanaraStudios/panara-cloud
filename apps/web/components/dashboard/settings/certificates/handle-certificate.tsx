"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { ProtectedIcon } from "@/components/glyphs";
import { Form } from "@/components/ui/form";
import { Textarea } from "@/components/ui/textarea";
import {
	FieldBlock,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	SelectField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import {
	type CertificateFormValues,
	certificateDefaults,
	certificateFields,
	certificateSchema,
	certificateValues,
} from "@/lib/certificate-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";

const LIST = "/settings/certificates";
const FORM_ID = "certificate-form";
const PEM_CLASS =
	"h-32 max-h-32 resize-none overflow-y-auto field-sizing-fixed font-mono text-[13px] md:text-[13px]";

/** Settings › Certificates › New or Edit certificate. */
export function CertificatePage({ certificateId }: { certificateId?: string }) {
	const certificate = useQuery(
		api.infra.certificates.get,
		certificateId
			? { certificateId: certificateId as Id<"certificates"> }
			: "skip",
	);
	const stored = useMemo(
		() => (certificate ? certificateValues(certificate) : null),
		[certificate],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="Certificates"
				title={certificateId ? "Edit certificate" : "New certificate"}
				description="Your own TLS certificate, for domains Let's Encrypt can't issue."
			/>
			{certificateId && certificate === undefined ? (
				<FormSkeleton groups={2} />
			) : certificateId && certificate === null ? (
				<NotFoundState
					icon={ProtectedIcon}
					noun="certificate"
					backHref={LIST}
					backLabel="Back to certificates"
				/>
			) : (
				<CertificateFields certificateId={certificateId} stored={stored} />
			)}
		</div>
	);
}

function CertificateFields({
	certificateId,
	stored,
}: {
	certificateId?: string;
	stored: CertificateFormValues | null;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !certificateId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<CertificateFormValues>({
		defaultValues: stored ?? certificateDefaults(),
		resolver: standardSchemaResolver(certificateSchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved certificate is taken in only while nothing
	// has been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	// The server is chosen once, when the certificate is added.
	const allServers = useQuery(api.servers.list, { organizationId: active.id });
	const servers = (allServers ?? []).filter(
		(server) => server.serverType === "deploy" && server.sshKeyId,
	);
	const serverOptions = [
		{ value: "local", label: "Panara Cloud host" },
		...servers.map((server) => ({
			value: server._id as string,
			label: `${server.name} (${server.ipAddress})`,
		})),
	];

	const createCertificate = useAction(api.infra.certificates.create);
	const updateCertificate = useAction(api.infra.certificates.update);
	const save = useFormSave<CertificateFormValues>({
		save: async (values) => {
			const fields = certificateFields(values);
			if (certificateId) {
				await updateCertificate({
					certificateId: certificateId as Id<"certificates">,
					name: fields.name,
					certificateData: fields.certificateData,
					privateKey: fields.privateKey || undefined,
				});
			} else {
				await createCertificate({
					organizationId: active.id,
					name: fields.name,
					certificateData: fields.certificateData,
					privateKey: fields.privateKey,
					serverId: fields.serverId as Id<"servers"> | undefined,
				});
			}
		},
		success: creating ? "Certificate added" : "Certificate saved",
		failure: creating
			? "Couldn't add the certificate"
			: "Couldn't save the certificate",
		onSaved: () => router.push(LIST),
	});

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				className="max-sm:[&_button[data-slot=button]]:min-h-9"
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit)}
			>
				<FormBody>
					<FormGroup
						title="Details"
						description={
							creating
								? "Its name in Panara Cloud and the server that serves it."
								: "Its name in Panara Cloud."
						}
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Wildcard example.com"
							autoFocus={focusFirst}
						/>
						{creating && servers.length > 0 ? (
							<SelectField
								control={form.control}
								name="serverId"
								label="Server"
								optional
								names="server"
								placeholder="Panara Cloud host"
								options={serverOptions}
								hint="The server whose proxy serves the certificate. Empty means the Panara Cloud host."
							/>
						) : null}
					</FormGroup>

					<FormGroup
						title="Files"
						description="The certificate and its private key, in PEM format."
					>
						<FieldBlock
							control={form.control}
							name="certificateData"
							label="Certificate"
							hint="Include the intermediate certificates after your own, if there are any."
						>
							{(field) => (
								<Textarea
									{...field}
									spellCheck={false}
									placeholder="-----BEGIN CERTIFICATE-----"
									className={PEM_CLASS}
								/>
							)}
						</FieldBlock>
						<FieldBlock
							control={form.control}
							name="privateKey"
							label="Private key"
							hint={
								creating
									? "Stored encrypted; it is never shown again."
									: "Leave it empty to keep the saved private key."
							}
						>
							{(field) => (
								<Textarea
									{...field}
									spellCheck={false}
									autoComplete="off"
									placeholder={
										creating ? "-----BEGIN PRIVATE KEY-----" : "Saved"
									}
									className={PEM_CLASS}
								/>
							)}
						</FieldBlock>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add certificate" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
