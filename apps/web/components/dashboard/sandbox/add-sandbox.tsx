"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import {
	AddIcon,
	ContainerIcon,
	InternetIcon,
	OfflineIcon,
	SandboxIcon,
	TemplateIcon,
} from "@/components/glyphs";
import { ImageGlyph } from "@/components/icons/server-icons";
import { Button } from "@/components/ui/button";
import { Form, FormControl } from "@/components/ui/form";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
	ChoiceField,
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormDisclosure,
	FormGroup,
	SelectField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { LOCAL_SERVER_ID, serverUrl } from "@/lib/navigation";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import {
	LOCAL_SANDBOX_SERVER,
	type SandboxFormValues,
	sandboxDefaults,
	sandboxInput,
	sandboxSchema,
	sandboxUsesAdvanced,
} from "@/lib/sandbox-form";

type SandboxTemplateName = NonNullable<
	FunctionArgs<typeof api.live.sandboxes.create>["template"]
>;

const SOURCES = [
	{ value: "template", label: "Template", icon: TemplateIcon },
	{ value: "image", label: "Custom image", icon: ContainerIcon },
] as const;

const NETWORK_MODES = [
	{ value: "isolated", label: "Isolated", icon: OfflineIcon },
	{ value: "internet", label: "Internet access", icon: InternetIcon },
] as const;

const FORM_ID = "add-sandbox-form";

interface Props {
	serverId?: string;
}

/** The Sandboxes page's primary action: opens the new-sandbox page. */
export const AddSandbox = ({ serverId }: Props) => (
	<Button
		nativeButton={false}
		render={
			<Link href={serverUrl(serverId ?? LOCAL_SERVER_ID, "sandboxes/new")} />
		}
	>
		<AddIcon data-icon="inline-start" />
		New sandbox
	</Button>
);

export const NewSandboxForm = ({ serverId }: Props) => {
	const router = useRouter();
	const { active } = useOrganization();
	const allServers = useQuery(api.servers.list, { organizationId: active.id });
	const servers = allServers?.filter((server) => server.sshKeyId);
	const templates = useQuery(api.live.sandboxes.templates, {});
	const create = useAction(api.live.sandboxes.create);
	const listUrl = serverUrl(serverId ?? LOCAL_SERVER_ID, "sandboxes");
	const focusFirst = useFirstFieldFocus(true);

	const webServerSettings = useQuery(api.infra.webServer.get, {});
	const showLocalOption = !(
		webServerSettings as { remoteServersOnly?: boolean } | undefined
	)?.remoteServersOnly;
	const serverOptions = [
		...(showLocalOption
			? [{ value: LOCAL_SANDBOX_SERVER, label: "Panara Cloud Server" }]
			: []),
		...(servers ?? []).map((server) => ({
			value: server._id as string,
			label: server.name,
		})),
	];

	const form = useForm<SandboxFormValues>({
		defaultValues: sandboxDefaults(serverId),
		resolver: standardSchemaResolver(sandboxSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const [source, runtime, envVars] = useWatch({
		control: form.control,
		name: ["source", "runtime", "envVars"],
	});
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const advancedHasError =
		!!form.formState.errors.runtime || !!form.formState.errors.envVars;

	const save = useFormSave<SandboxFormValues>({
		save: async (values) => {
			const input = sandboxInput<SandboxTemplateName>(values);
			const sandbox = await create({
				organizationId: active.id,
				...input,
				serverId: input.serverId as Id<"servers"> | undefined,
			});
			form.reset();
			router.push(
				`/servers/${input.serverId || "local"}/sandboxes/${sandbox.sandboxId}`,
			);
		},
		success: "Sandbox created",
		failure: "Couldn't create the sandbox",
	});

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit, (errors) => {
					if (errors.runtime || errors.envVars) setAdvancedOpen(true);
				})}
			>
				<FormBody>
					<FormGroup
						title="Sandbox"
						description="A name to find it by, and the server it runs on."
					>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							optional
							autoFocus={focusFirst}
							placeholder="my-sandbox"
						/>
						{(servers?.length ?? 0) > 0 ? (
							<SelectField
								control={form.control}
								name="serverId"
								label="Server"
								names="server"
								options={serverOptions}
								placeholder="Choose a server"
							/>
						) : null}
					</FormGroup>
					<FormGroup
						title="Image"
						description="What runs inside: a ready template or any image you name."
					>
						<ChoiceField
							control={form.control}
							name="source"
							label="Start from"
							options={SOURCES}
						/>
						{source === "template" ? (
							<FieldBlock
								control={form.control}
								name="template"
								label="Template"
								wrapControl={false}
							>
								{(field, state) => (
									<Select
										value={field.value || null}
										onValueChange={(value) => field.onChange(value ?? "")}
									>
										<FormControl>
											<SelectTrigger
												ref={field.ref}
												onBlur={field.onBlur}
												aria-invalid={!!state.error}
												className="w-full"
											>
												<SelectValue placeholder="Choose a template" />
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											{(templates ?? []).map((template) => (
												<SelectItem key={template.name} value={template.name}>
													<ImageGlyph
														image={template.image}
														fallback={SandboxIcon}
													/>
													<span className="capitalize">{template.name}</span>
													<span className="text-muted-foreground">
														{" "}
														· {template.description}
													</span>
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								)}
							</FieldBlock>
						) : (
							<TextField
								control={form.control}
								name="image"
								label="Image"
								mono
								placeholder="alpine:3.20"
								hint="It must contain a POSIX shell (sh) and tail."
							/>
						)}
					</FormGroup>
					<FormGroup
						title="Limits"
						description="What the sandbox may use, and how long it lives when idle."
					>
						<FieldRow>
							<TextField
								control={form.control}
								name="cpu"
								label="CPU cores"
								inputMode="decimal"
								placeholder="1"
							/>
							<TextField
								control={form.control}
								name="memoryMb"
								label="Memory (MB)"
								inputMode="numeric"
								placeholder="512"
							/>
						</FieldRow>
						<TextField
							control={form.control}
							name="timeoutMinutes"
							label="Idle timeout (minutes)"
							inputMode="decimal"
							placeholder="5"
							hint="The sandbox is removed when it has been idle this long."
						/>
					</FormGroup>
					<FormGroup
						title="Network"
						description="Sandboxes are never attached to panara-cloud-network or any application network."
					>
						<ChoiceField
							control={form.control}
							name="networkMode"
							label="Network access"
							options={NETWORK_MODES}
							hint={(value) =>
								value === "internet"
									? "It can reach the internet."
									: "It has no network access at all."
							}
						/>
					</FormGroup>
					<FormDisclosure
						title="Runtime and environment"
						summary="A container runtime such as gVisor, and environment variables. Empty uses Docker's default runtime."
						open={
							advancedOpen ||
							advancedHasError ||
							sandboxUsesAdvanced({ runtime, envVars })
						}
						onOpenChange={setAdvancedOpen}
					>
						<TextField
							control={form.control}
							name="runtime"
							label="Runtime"
							optional
							mono
							placeholder="runc"
							hint="For example runsc (gVisor). It must be registered with Docker on the server."
						/>
						<FieldBlock
							control={form.control}
							name="envVars"
							label="Environment variables"
							optional
							hint="One KEY=value per line."
						>
							{(field) => (
								<Textarea
									{...field}
									spellCheck={false}
									placeholder={"KEY=value\nOTHER=value"}
									className="min-h-24 font-mono text-[13px] md:text-[13px]"
								/>
							)}
						</FieldBlock>
					</FormDisclosure>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating
					submitLabel="Create sandbox"
					cancelHref={listUrl}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
};
