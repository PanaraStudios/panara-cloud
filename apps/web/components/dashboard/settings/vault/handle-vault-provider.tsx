"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { LockIcon } from "@/components/glyphs";
import { vaultProviderIcons } from "@/components/icons/vault-provider-icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Form } from "@/components/ui/form";
import {
	ChoiceField,
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	SelectField,
	TestConnection,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import {
	connectionChanged,
	SCALEWAY_REGIONS,
	toggleEnvironment,
	toggleProject,
	VAULT_FIELDS,
	VAULT_PROVIDERS,
	type VaultProviderFormValues,
	type VaultProviderType,
	vaultAssignments,
	vaultFieldKeys,
	vaultProviderConfig,
	vaultProviderDefaults,
	vaultProviderSchema,
	vaultProviderValues,
} from "@/lib/vault-provider-form";

const LIST = "/settings/secrets";
const FORM_ID = "vault-provider-form";

const PROVIDER_CHOICES = VAULT_PROVIDERS.map((provider) => ({
	...provider,
	icon: vaultProviderIcons[provider.value],
}));

const providerLabel = (type: VaultProviderType) =>
	VAULT_PROVIDERS.find((provider) => provider.value === type)?.label ?? type;

const Code = ({ children }: { children: React.ReactNode }) => (
	<code className="font-mono text-[12px]">{children}</code>
);

/** How a secret of each provider is referenced, and what the provider
    needs set up first. */
const CONNECTION_NOTE: Record<VaultProviderType, React.ReactNode> = {
	hashicorp: (
		<>
			Reference a secret as{" "}
			<Code>{"${{vault.<name>.path/to/secret:FIELD}}"}</Code>.
		</>
	),
	infisical: (
		<>
			Reference a secret as <Code>{"${{vault.<name>.<secret>}}"}</Code>.
		</>
	),
	aws: (
		<>
			Reference a secret as <Code>{"${{vault.<name>.secret-name}}"}</Code>, or{" "}
			<Code>{"${{vault.<name>.secret-name:field}}"}</Code> for JSON secrets.
		</>
	),
	"aws-parameter-store": (
		<>
			Reference a parameter as{" "}
			<Code>{"${{vault.<name>./path/to/parameter}}"}</Code>. SecureString
			parameters are decrypted automatically. Resolution requires{" "}
			<Code>ssm:GetParameters</Code>, discovery{" "}
			<Code>ssm:DescribeParameters</Code>, and customer-managed KMS keys also{" "}
			<Code>kms:Decrypt</Code>.
		</>
	),
	doppler: (
		<>
			Reference a secret as <Code>{"${{vault.<name>.<secret>}}"}</Code>.
		</>
	),
	azure: (
		<>
			An App Registration with the "Key Vault Secrets User" role on the vault.
			Reference a secret as <Code>{"${{vault.<name>.secret-name}}"}</Code>.
		</>
	),
	scaleway: (
		<>
			Reference a secret as <Code>{"${{vault.<name>.secret-name}}"}</Code>,{" "}
			<Code>{"${{vault.<name>.folder/secret-name}}"}</Code> for one in a path,
			or <Code>{"${{vault.<name>.secret-name:field}}"}</Code> for JSON secrets.
		</>
	),
	phase: (
		<>
			Reference a secret as <Code>{"${{vault.<name>.SECRET_KEY}}"}</Code>.
		</>
	),
};

/** Settings › Secrets › New or Edit vault. */
export function HandleVaultProvider({
	vaultProviderId,
}: {
	vaultProviderId?: string;
}) {
	const provider = useQuery(
		api.platform.vault.get,
		vaultProviderId
			? { vaultProviderId: vaultProviderId as Id<"vaultProviders"> }
			: "skip",
	);
	const stored = useMemo(
		() => (provider ? vaultProviderValues(provider) : null),
		[provider],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="Secrets"
				title={vaultProviderId ? "Edit vault" : "New vault"}
				description="Environment values are pulled from it at deploy time."
			/>
			{vaultProviderId && provider === undefined ? (
				<FormSkeleton groups={3} />
			) : vaultProviderId && provider === null ? (
				<NotFoundState
					icon={LockIcon}
					noun="vault"
					backHref={LIST}
					backLabel="Back to secrets"
				/>
			) : (
				<VaultProviderFields
					vaultProviderId={vaultProviderId}
					stored={stored}
				/>
			)}
		</div>
	);
}

function VaultProviderFields({
	vaultProviderId,
	stored,
}: {
	vaultProviderId?: string;
	stored: VaultProviderFormValues | null;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !vaultProviderId;
	const providerId = vaultProviderId as Id<"vaultProviders"> | undefined;
	const focusFirst = useFirstFieldFocus(creating);
	const saved = useRef(stored);
	saved.current = stored;
	const form = useForm<VaultProviderFormValues>({
		defaultValues: stored ?? vaultProviderDefaults(),
		resolver: standardSchemaResolver(
			vaultProviderSchema(creating, () => saved.current),
		),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved vault is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const createProvider = useAction(api.platform.vaultActions.create);
	const updateProvider = useAction(api.platform.vaultActions.update);
	const testConnection = useAction(api.platform.vaultActions.testConnection);
	const projects = useQuery(api.projects.all, { organizationId: active.id });

	const save = useFormSave<VaultProviderFormValues>({
		save: async (values) => {
			const { providerType, config } = vaultProviderConfig(values, !creating);
			const assignments = vaultAssignments(values).map((assignment) => ({
				projectId: assignment.projectId as Id<"projects">,
				environmentIds: assignment.environmentIds as Id<"environments">[],
			}));
			if (providerId) {
				await updateProvider({
					vaultProviderId: providerId,
					name: values.name,
					providerType,
					config,
					assignments,
				});
			} else {
				await createProvider({
					organizationId: active.id,
					name: values.name,
					providerType,
					config,
					assignments,
				});
			}
		},
		success: creating ? "Vault connected" : "Vault saved",
		failure: creating
			? "Couldn't connect the vault"
			: "Couldn't save the vault",
		onSaved: () => router.push(LIST),
	});

	const values = useWatch({ control: form.control });
	const providerType = (values.providerType ??
		"hashicorp") as VaultProviderType;
	const retype =
		!creating &&
		connectionChanged(
			{ ...vaultProviderDefaults(), ...values } as VaultProviderFormValues,
			stored,
		);
	const tested = VAULT_FIELDS[providerType].map(
		(field) => values[field.key] ?? "",
	);

	const runTest = async () => {
		const ok = await form.trigger(vaultFieldKeys(providerType), {
			shouldFocus: true,
		});
		if (!ok) return null;
		await testConnection({
			organizationId: active.id,
			...vaultProviderConfig(form.getValues(), !creating),
			...(providerId && { vaultProviderId: providerId }),
		});
		return `Connected to ${providerLabel(providerType)}`;
	};

	const text = (
		name: keyof VaultProviderFormValues,
		label: string,
		extra: {
			placeholder?: string;
			hint?: React.ReactNode;
			optional?: boolean;
			mono?: boolean;
		} = {},
	) => (
		<TextField
			key={name}
			control={form.control}
			name={name}
			label={label}
			{...extra}
		/>
	);

	const secret = (
		name: keyof VaultProviderFormValues,
		label: string,
		noun: string,
		extra: { placeholder?: string; hint?: React.ReactNode } = {},
	) => (
		<TextField
			key={name}
			control={form.control}
			name={name}
			label={label}
			type="password"
			autoComplete="one-time-code"
			placeholder={creating ? extra.placeholder : "Saved"}
			hint={
				<>
					{extra.hint ? <>{extra.hint} </> : null}
					{creating
						? "Stored encrypted; it is never shown again."
						: retype
							? `Enter the ${noun} again: the saved one isn't kept when the connection settings change.`
							: `Leave it empty to keep the saved ${noun}.`}
				</>
			}
		/>
	);

	const aws = (
		<>
			{text("region", "Region", { placeholder: "us-east-1", mono: true })}
			<FieldRow>
				{text("accessKeyId", "Access key ID", { mono: true })}
				{secret("secretAccessKey", "Secret access key", "key")}
			</FieldRow>
			{text("awsEndpoint", "Endpoint", {
				optional: true,
				placeholder: "http://localhost:4566",
				mono: true,
				hint: "For VPC endpoints or API-compatible emulators.",
			})}
			{providerType === "aws-parameter-store"
				? text("parameterPath", "Discovery path", {
						optional: true,
						placeholder: "/production/my-app",
						mono: true,
						hint: "Limits parameter browsing and autocomplete to this hierarchy. IAM permissions remain the security boundary.",
					})
				: null}
		</>
	);

	const connection: Record<VaultProviderType, React.ReactNode> = {
		hashicorp: (
			<>
				{text("url", "Vault URL", {
					placeholder: "https://vault.example.com:8200",
					mono: true,
				})}
				{secret("token", "Token", "token")}
				<FieldRow>
					{text("mount", "KV mount", { placeholder: "secret", mono: true })}
					{text("namespace", "Namespace", {
						optional: true,
						placeholder: "admin",
						mono: true,
					})}
				</FieldRow>
			</>
		),
		infisical: (
			<>
				{text("siteUrl", "Site URL", {
					placeholder: "https://app.infisical.com",
					mono: true,
				})}
				<FieldRow>
					{text("clientId", "Client ID", { mono: true })}
					{secret("clientSecret", "Client secret", "secret")}
				</FieldRow>
				<FieldRow>
					{text("projectId", "Project ID", { mono: true })}
					{text("environmentSlug", "Environment", {
						placeholder: "prod",
						mono: true,
					})}
				</FieldRow>
				{text("secretPath", "Secret path", {
					optional: true,
					placeholder: "/",
					mono: true,
				})}
			</>
		),
		aws,
		"aws-parameter-store": aws,
		doppler: (
			<>
				{secret("serviceToken", "Token", "token", {
					placeholder: "dp.st…",
					hint: "Service tokens (dp.st.) are recommended: read-only and scoped to one project and config.",
				})}
				<FieldRow>
					{text("dopplerProject", "Project", {
						optional: true,
						placeholder: "my-project",
						mono: true,
						hint: "Only for personal (dp.pt.) or CLI (dp.ct.) tokens.",
					})}
					{text("dopplerConfig", "Config", {
						optional: true,
						placeholder: "prd",
						mono: true,
						hint: "Service tokens already carry both.",
					})}
				</FieldRow>
			</>
		),
		azure: (
			<>
				{text("vaultUri", "Vault URI", {
					placeholder: "https://my-vault.vault.azure.net",
					mono: true,
				})}
				{text("tenantId", "Tenant ID", { mono: true })}
				<FieldRow>
					{text("azureClientId", "Client ID", { mono: true })}
					{secret("azureClientSecret", "Client secret", "secret")}
				</FieldRow>
			</>
		),
		scaleway: (
			<>
				<FieldRow>
					<SelectField
						control={form.control}
						name="scalewayRegion"
						label="Region"
						names="region"
						options={SCALEWAY_REGIONS}
					/>
					{text("scalewayProjectId", "Project ID", {
						placeholder: "00000000-0000-0000-0000-000000000000",
						mono: true,
					})}
				</FieldRow>
				{secret("scalewaySecretKey", "Secret key", "key", {
					hint: (
						<>
							The secret key of an API key with the{" "}
							<Code>SecretManagerReadOnly</Code> permission set.
						</>
					),
				})}
				{text("scalewayApiUrl", "API URL", {
					optional: true,
					placeholder: "https://api.scaleway.com",
					mono: true,
				})}
			</>
		),
		phase: (
			<>
				{secret("phaseToken", "Service account REST API token", "token", {
					hint: (
						<>
							The REST API token of a Service Account, not the CLI/SDK{" "}
							<Code>pss_*</Code> token, without the <Code>ServiceAccount</Code>{" "}
							prefix. The Phase app needs Server-side Encryption (SSE) turned
							on.
						</>
					),
				})}
				<FieldRow>
					{text("phaseAppId", "App ID", {
						placeholder: "00000000-0000-0000-0000-000000000000",
						mono: true,
					})}
					{text("phaseEnv", "Environment", { placeholder: "Production" })}
				</FieldRow>
				{text("phasePath", "Secret path", {
					optional: true,
					placeholder: "/",
					mono: true,
				})}
				{text("phaseApiUrl", "API URL", {
					optional: true,
					placeholder: "https://api.phase.dev",
					mono: true,
					hint: (
						<>
							Self-hosted Phase defaults to{" "}
							<Code>{"${HTTP_PROTOCOL}${HOST}/service/public"}</Code>.
						</>
					),
				})}
			</>
		),
	};
	const assignments = useWatch({
		control: form.control,
		name: "assignments",
	});
	const allChosen =
		!!projects?.length && assignments.length === projects.length;
	const setAssignments = (next: VaultProviderFormValues["assignments"]) =>
		form.setValue("assignments", next, {
			shouldDirty: true,
			shouldValidate: form.formState.submitCount > 0,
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
						title="Vault"
						description={
							creating
								? "Where your secrets are kept, and its name in Panara Cloud."
								: `${providerLabel(providerType)}. The provider can't be changed; connect another vault instead.`
						}
					>
						{creating ? (
							<ChoiceField
								control={form.control}
								name="providerType"
								label="Provider"
								options={PROVIDER_CHOICES}
								onChange={() => form.clearErrors()}
							/>
						) : null}
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="prod-vault"
							mono
							hint={
								<>
									Used in <Code>{"${{vault.<name>.<secret>}}"}</Code>: letters,
									numbers, dashes and underscores.
								</>
							}
							autoFocus={focusFirst}
						/>
					</FormGroup>

					<FormGroup
						title="Connection"
						description={CONNECTION_NOTE[providerType]}
					>
						{connection[providerType]}
						<TestConnection run={runTest} values={tested} />
					</FormGroup>

					<FormGroup
						title="Access"
						description="Only the chosen projects can reference this vault. Choose environments to narrow it further."
					>
						<FieldBlock
							control={form.control}
							name="assignments"
							label="Projects"
							wrapControl={false}
							hint={
								projects === undefined
									? "Loading projects…"
									: projects.length === 0
										? "No projects yet."
										: assignments.length === 0
											? "None chosen yet, so no project can use it."
											: undefined
							}
							addon={
								projects?.length ? (
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={() =>
											setAssignments(
												allChosen
													? []
													: projects.map((project) => ({
															projectId: project.projectId,
															environmentIds: [],
														})),
											)
										}
									>
										{allChosen ? "Clear all" : "Select all"}
									</Button>
								) : null
							}
						>
							{() => (
								<div className="flex min-w-0 flex-col gap-3 pt-1">
									{projects?.map((project) => {
										const assignment = assignments.find(
											(a) => a.projectId === project.projectId,
										);
										return (
											<div
												key={project.projectId}
												className="flex flex-col gap-2"
											>
												{/* biome-ignore lint/a11y/noLabelWithoutControl: wraps a checkbox */}
												<label className="flex cursor-pointer items-center gap-2 text-sm">
													<Checkbox
														checked={!!assignment}
														onCheckedChange={() =>
															setAssignments(
																toggleProject(assignments, project.projectId),
															)
														}
													/>
													{project.name}
												</label>
												{assignment ? (
													<div className="flex flex-wrap gap-x-4 gap-y-2 pl-6">
														{project.environments?.map((environment) => (
															// biome-ignore lint/a11y/noLabelWithoutControl: wraps a checkbox
															<label
																key={environment.environmentId}
																className="flex cursor-pointer items-center gap-1.5 text-[13px] text-muted-foreground"
															>
																<Checkbox
																	checked={assignment.environmentIds.includes(
																		environment.environmentId,
																	)}
																	onCheckedChange={() =>
																		setAssignments(
																			toggleEnvironment(
																				assignments,
																				project.projectId,
																				environment.environmentId,
																			),
																		)
																	}
																/>
																{environment.name}
															</label>
														))}
														{assignment.environmentIds.length === 0 ? (
															<span className="text-[13px] text-muted-foreground">
																All environments
															</span>
														) : null}
													</div>
												) : null}
											</div>
										);
									})}
								</div>
							)}
						</FieldBlock>
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Connect vault" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
