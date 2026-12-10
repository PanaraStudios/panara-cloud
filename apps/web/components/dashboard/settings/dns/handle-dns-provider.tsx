"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { InternetIcon } from "@/components/glyphs";
import { dnsProviderIcons } from "@/components/icons/dns-provider-icons";
import { Form } from "@/components/ui/form";
import {
	ChoiceField,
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
import {
	DNS_FIELDS,
	DNS_PROVIDERS,
	type DnsProviderFormValues,
	type DnsProviderType,
	dnsProviderConfig,
	dnsProviderDefaults,
	dnsProviderSchema,
	dnsProviderValues,
	OVH_ENDPOINTS,
} from "@/lib/dns-provider-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";

const PROVIDER_CHOICES = DNS_PROVIDERS.map((provider) => ({
	...provider,
	icon: dnsProviderIcons[provider.value],
}));

const LIST = "/settings/dns";
const FORM_ID = "dns-provider-form";

const providerLabel = (type: DnsProviderType) =>
	DNS_PROVIDERS.find((provider) => provider.value === type)?.label ?? type;

/** Settings › DNS › New or Edit DNS provider. */
export function DnsProviderPage({ dnsProviderId }: { dnsProviderId?: string }) {
	const provider = useQuery(
		api.platform.dns.get,
		dnsProviderId
			? { dnsProviderId: dnsProviderId as Id<"dnsProviders"> }
			: "skip",
	);
	const stored = useMemo(
		() => (provider ? dnsProviderValues(provider) : null),
		[provider],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="DNS"
				title={dnsProviderId ? "Edit DNS provider" : "New DNS provider"}
				description="Panara Cloud creates records with it when you add a domain."
			/>
			{dnsProviderId && provider === undefined ? (
				<FormSkeleton groups={2} />
			) : dnsProviderId && provider === null ? (
				<NotFoundState
					icon={InternetIcon}
					noun="DNS provider"
					backHref={LIST}
					backLabel="Back to DNS"
				/>
			) : (
				<DnsProviderFields dnsProviderId={dnsProviderId} stored={stored} />
			)}
		</div>
	);
}

/** One line on where each provider's credentials come from. */
const CREDENTIALS_NOTE: Record<DnsProviderType, React.ReactNode> = {
	cloudflare:
		"Create a token scoped to Zone, DNS, Edit for the zones Panara Cloud manages. Avoid the Global API Key.",
	route53: (
		<>
			Use an IAM user or role allowed only <code>route53:ListHostedZones</code>,{" "}
			<code>route53:ListResourceRecordSets</code> and{" "}
			<code>route53:ChangeResourceRecordSets</code>. Avoid root account keys.
		</>
	),
	porkbun:
		"Create the keys at porkbun.com/account/api, and turn on API access for the domains Panara Cloud manages.",
	infomaniak: (
		<>
			Create a token at manager.infomaniak.com with the <code>domain:read</code>
			, <code>dns:read</code> and <code>dns:write</code> scopes.
		</>
	),
	ovh: (
		<>
			Create all three keys at once at api.ovh.com/createToken, with exactly
			these rights: <code>GET /domain/zone</code>,{" "}
			<code>GET /domain/zone/*</code>, <code>POST /domain/zone/*</code>,{" "}
			<code>PUT /domain/zone/*</code> and <code>DELETE /domain/zone/*</code>.
			The first one lists your zones and is granted on its own, because OVH
			matches rights by exact path.
		</>
	),
};

function DnsProviderFields({
	dnsProviderId,
	stored,
}: {
	dnsProviderId?: string;
	stored: DnsProviderFormValues | null;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !dnsProviderId;
	const providerId = dnsProviderId as Id<"dnsProviders"> | undefined;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<DnsProviderFormValues>({
		defaultValues: stored ?? dnsProviderDefaults(),
		resolver: standardSchemaResolver(dnsProviderSchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved provider is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const createProvider = useAction(api.platform.dnsActions.create);
	const updateProvider = useAction(api.platform.dnsActions.update);
	const testConnection = useAction(api.platform.dnsActions.testConnection);

	const save = useFormSave<DnsProviderFormValues>({
		save: async (values) => {
			const { providerType, config } = dnsProviderConfig(values, !creating);
			if (providerId) {
				await updateProvider({
					dnsProviderId: providerId,
					name: values.name,
					providerType,
					config,
				});
			} else {
				await createProvider({
					organizationId: active.id,
					name: values.name,
					providerType,
					config,
				});
			}
		},
		success: creating ? "DNS provider added" : "DNS provider saved",
		failure: creating
			? "Couldn't add the DNS provider"
			: "Couldn't save the DNS provider",
		onSaved: () => router.push(LIST),
	});

	const values = useWatch({ control: form.control });
	const providerType = (values.providerType ?? "cloudflare") as DnsProviderType;
	const tested = DNS_FIELDS[providerType].map(
		(field) => values[field.key] ?? "",
	);

	const runTest = async () => {
		const ok = await form.trigger(
			DNS_FIELDS[providerType].map((field) => field.key),
			{ shouldFocus: true },
		);
		if (!ok) return null;
		await testConnection({
			organizationId: active.id,
			...dnsProviderConfig(form.getValues(), !creating),
			...(providerId && { dnsProviderId: providerId }),
		});
		return `Connected to ${providerLabel(providerType)}`;
	};

	const secretField = (
		name: keyof DnsProviderFormValues,
		label: string,
		noun: string,
	) => (
		<TextField
			control={form.control}
			name={name}
			label={label}
			type="password"
			autoComplete="one-time-code"
			placeholder={creating ? "" : "Saved"}
			hint={
				creating
					? "Stored encrypted; it is never shown again."
					: `Leave it empty to keep the saved ${noun}.`
			}
		/>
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
					<FormGroup
						title="Provider"
						description={
							creating
								? "Where your DNS zones are, and its name in Panara Cloud."
								: `${providerLabel(providerType)}. The provider can't be changed; add another one instead.`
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
							placeholder="prod-cloudflare"
							mono
							hint="Letters, numbers, dashes and underscores."
							autoFocus={focusFirst}
						/>
					</FormGroup>

					<FormGroup
						title="Credentials"
						description={CREDENTIALS_NOTE[providerType]}
					>
						{providerType === "cloudflare" || providerType === "infomaniak"
							? secretField("apiToken", "API token", "token")
							: null}
						{providerType === "route53" ? (
							<FieldRow>
								{secretField("accessKeyId", "Access key ID", "key ID")}
								{secretField("secretAccessKey", "Secret access key", "key")}
							</FieldRow>
						) : null}
						{providerType === "porkbun" ? (
							<FieldRow>
								{secretField("apiKey", "API key", "key")}
								{secretField("secretApiKey", "Secret API key", "key")}
							</FieldRow>
						) : null}
						{providerType === "ovh" ? (
							<>
								<FieldRow>
									<SelectField
										control={form.control}
										name="endpoint"
										label="API endpoint"
										names="region"
										options={OVH_ENDPOINTS}
									/>
									<TextField
										control={form.control}
										name="applicationKey"
										label="Application key"
										mono
									/>
								</FieldRow>
								<FieldRow>
									{secretField(
										"applicationSecret",
										"Application secret",
										"secret",
									)}
									{secretField("consumerKey", "Consumer key", "key")}
								</FieldRow>
								<TextField
									control={form.control}
									name="zone"
									label="Zone"
									optional
									placeholder="example.com"
									mono
									hint="Limits Panara Cloud to this zone, and the first right isn't needed. Limit the token to it too for a hard guarantee."
								/>
							</>
						) : null}
						<TestConnection run={runTest} values={tested} />
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add DNS provider" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
