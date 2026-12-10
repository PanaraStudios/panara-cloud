"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { KeyIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { CopyButton, NotFoundState } from "@/components/ui-kit/primitives";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import {
	keyFileName,
	type SshKeyFormValues,
	sshKeyDefaults,
	sshKeySchema,
	sshKeyValues,
} from "@/lib/ssh-key-form";

const LIST = "/settings/ssh-keys";
const FORM_ID = "ssh-key-form";

/** Settings › SSH keys › New or Edit SSH key. */
export function SshKeyPage({ sshKeyId }: { sshKeyId?: string }) {
	const { active } = useOrganization();
	const keys = useQuery(
		api.sshKeys.list,
		sshKeyId ? { organizationId: active.id } : "skip",
	);
	const key = keys?.find((item) => item._id === sshKeyId);
	const stored = useMemo(() => (key ? sshKeyValues(key) : null), [key]);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="SSH keys"
				title={sshKeyId ? "Edit SSH key" : "New SSH key"}
				description="A key Panara Cloud uses to reach your servers and to clone private repositories."
			/>
			{sshKeyId && keys === undefined ? (
				<FormSkeleton groups={2} />
			) : sshKeyId && !key ? (
				<NotFoundState
					icon={KeyIcon}
					noun="SSH key"
					backHref={LIST}
					backLabel="Back to SSH keys"
				/>
			) : (
				<SshKeyFields sshKeyId={sshKeyId} stored={stored} />
			)}
		</div>
	);
}

function download(filename: string, content: string) {
	const url = window.URL.createObjectURL(
		new Blob([content], { type: "text/plain" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	window.URL.revokeObjectURL(url);
}

function SshKeyFields({
	sshKeyId,
	stored,
}: {
	sshKeyId?: string;
	stored: SshKeyFormValues | null;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !sshKeyId;
	const focusFirst = useFirstFieldFocus(creating);
	const publicKeyId = useId();
	const form = useForm<SshKeyFormValues>({
		defaultValues: stored ?? sshKeyDefaults(),
		resolver: standardSchemaResolver(sshKeySchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved key is taken in only while nothing has been
	// edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const createKey = useAction(api.sshKeys.create);
	const updateKey = useMutation(api.sshKeys.update);
	const generateKeyPair = useAction(api.sources.sshKeygen.generateKeyPair);
	const [generating, setGenerating] = useState(false);

	const save = useFormSave<SshKeyFormValues>({
		save: async (values) => {
			if (sshKeyId) {
				await updateKey({
					sshKeyId: sshKeyId as Id<"sshKeys">,
					name: values.name,
					description: values.description,
				});
			} else {
				await createKey({
					organizationId: active.id,
					name: values.name,
					description: values.description,
					publicKey: values.publicKey,
					privateKey: values.privateKey,
				});
			}
		},
		success: creating ? "SSH key added" : "SSH key saved",
		failure: creating
			? "Couldn't add the SSH key"
			: "Couldn't save the SSH key",
		onSaved: () => router.push(LIST),
	});

	const generate = async (type: "ed25519" | "rsa") => {
		setGenerating(true);
		try {
			const pair = await generateKeyPair({ organizationId: active.id, type });
			const options = {
				shouldDirty: true,
				shouldValidate: form.formState.isSubmitted,
			};
			form.setValue("privateKey", pair.privateKey, options);
			form.setValue("publicKey", pair.publicKey, options);
			toast.success("Key pair generated");
		} catch {
			toast.error("Couldn't generate the key pair");
		} finally {
			setGenerating(false);
		}
	};

	const [name, publicKey, privateKey] = useWatch({
		control: form.control,
		name: ["name", "publicKey", "privateKey"],
	});
	const downloadKey = (keyType: "private" | "public") =>
		download(
			keyFileName(keyType, { name, publicKey }, sshKeyId),
			keyType === "private" ? privateKey : publicKey,
		);

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit)}
			>
				<FormBody>
					<FormGroup title="Key" description="Its name in Panara Cloud.">
						<FieldRow>
							<TextField
								control={form.control}
								name="name"
								label="Name"
								placeholder="Production servers"
								autoFocus={focusFirst}
							/>
							<TextField
								control={form.control}
								name="description"
								label="Description"
								optional
								placeholder="Hetzner fleet"
							/>
						</FieldRow>
					</FormGroup>

					{creating ? (
						<FormGroup
							title="Key pair"
							description="Paste a pair you have, or generate one here. The private key never leaves the server."
						>
							<div className="flex flex-wrap gap-2">
								<Button
									type="button"
									variant="outline"
									disabled={generating}
									onClick={() => void generate("ed25519")}
								>
									Generate ED25519
								</Button>
								<Button
									type="button"
									variant="outline"
									disabled={generating}
									onClick={() => void generate("rsa")}
								>
									Generate RSA 4096
								</Button>
							</div>
							<FieldBlock
								control={form.control}
								name="privateKey"
								label="Private key"
							>
								{(field) => (
									<Textarea
										{...field}
										placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
										rows={6}
										spellCheck={false}
										className="font-mono text-[13px] md:text-[13px]"
									/>
								)}
							</FieldBlock>
							<TextField
								control={form.control}
								name="publicKey"
								label="Public key"
								placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5…"
								mono
								hint="Add it to authorized_keys on the servers this key reaches."
							/>
							{privateKey || publicKey ? (
								<div className="flex flex-wrap gap-2">
									{privateKey ? (
										<Button
											type="button"
											variant="outline"
											onClick={() => downloadKey("private")}
										>
											Download private key
										</Button>
									) : null}
									{publicKey ? (
										<Button
											type="button"
											variant="outline"
											onClick={() => downloadKey("public")}
										>
											Download public key
										</Button>
									) : null}
								</div>
							) : null}
						</FormGroup>
					) : (
						<FormGroup
							title="Key pair"
							description="The private key stays on the server and is never shown."
						>
							<div className="flex min-w-0 flex-col gap-2">
								<Label htmlFor={publicKeyId}>Public key</Label>
								<InputGroup>
									<InputGroupInput
										id={publicKeyId}
										readOnly
										value={publicKey}
										className="font-mono text-[13px] md:text-[13px]"
									/>
									<InputGroupAddon align="inline-end">
										<CopyButton value={publicKey} label="Public key" />
									</InputGroupAddon>
								</InputGroup>
								<p className="text-[13px] text-muted-foreground leading-snug">
									Add it to authorized_keys on the servers this key reaches.
								</p>
							</div>
							<div>
								<Button
									type="button"
									variant="outline"
									onClick={() => downloadKey("public")}
								>
									Download public key
								</Button>
							</div>
						</FormGroup>
					)}
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add SSH key" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
