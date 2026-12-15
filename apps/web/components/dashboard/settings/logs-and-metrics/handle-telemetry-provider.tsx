"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { ActivityIcon } from "@/components/glyphs";
import { telemetryProviderIcons } from "@/components/icons/telemetry-provider-icons";
import { Button } from "@/components/ui/button";
import { Form, FormControl } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	ChoiceField,
	FieldBlock,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	SwitchField,
	TestConnection,
	TextField,
	useFirstFieldFocus,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";
import {
	agentsUsingProvider,
	type CredentialField,
	credentialChanges,
	missingFields,
	SIGNAL_OPTIONS,
	sentenceLabel,
	type TelemetryFormValues,
	TOP_LEVEL_KEYS,
	telemetryDefaults,
	telemetryPayload,
	telemetrySchema,
	telemetryValues,
	toSignals,
	visibleFields,
} from "@/lib/telemetry-form";
import { useReapplyWarning } from "./reapply-warning";

type CreateArgs = FunctionArgs<typeof api.platform.telemetryActions.create>;
type ProviderType = CreateArgs["providerType"];

const LIST = "/settings/logs-and-metrics";
const baseResolver = standardSchemaResolver(telemetrySchema);
const FORM_ID = "telemetry-provider-form";

/** Settings › Logs & metrics › New or Edit destination. */
export function TelemetryProviderPage({
	telemetryProviderId,
}: {
	telemetryProviderId?: string;
}) {
	const provider = useQuery(
		api.platform.telemetry.get,
		telemetryProviderId
			? {
					telemetryProviderId: telemetryProviderId as Id<"telemetryProviders">,
				}
			: "skip",
	);
	const stored = useMemo(
		() => (provider ? telemetryValues(provider) : null),
		[provider],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="Logs & metrics"
				title={telemetryProviderId ? "Edit destination" : "New destination"}
				description="Vector ships container logs and server and container metrics from every server it runs on to this destination."
			/>
			{telemetryProviderId && provider === undefined ? (
				<FormSkeleton groups={2} />
			) : telemetryProviderId && provider === null ? (
				<NotFoundState
					icon={ActivityIcon}
					noun="destination"
					backHref={LIST}
					backLabel="Back to logs & metrics"
				/>
			) : (
				<TelemetryFields
					telemetryProviderId={telemetryProviderId}
					stored={stored}
					storedSignals={provider?.signals.join(",")}
				/>
			)}
		</div>
	);
}

function TelemetryFields({
	telemetryProviderId,
	stored,
	storedSignals,
}: {
	telemetryProviderId?: string;
	stored: TelemetryFormValues | null;
	storedSignals?: string;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !telemetryProviderId;
	const providerId = telemetryProviderId as
		| Id<"telemetryProviders">
		| undefined;
	const focusFirst = useFirstFieldFocus(creating);
	const visibleRef = useRef<CredentialField[]>([]);
	const form = useForm<TelemetryFormValues>({
		defaultValues: stored ?? telemetryDefaults(),
		resolver: async (formValues, context, options) => {
			const result = await baseResolver(formValues, context, options);
			// Required credentials depend on the type and what it sends, so
			// they are checked here with the schema's errors.
			const missing = missingFields(formValues, visibleRef.current, !creating);
			if (missing.length === 0) return result;
			const fieldErrors = Object.fromEntries(
				missing.map((field) => [
					field.key,
					{ type: "manual", message: field.message },
				]),
			);
			return {
				values: {},
				errors: {
					...result.errors,
					fields: { ...(result.errors.fields ?? {}), ...fieldErrors },
				},
			} as typeof result;
		},
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved destination is taken in only while nothing
	// has been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);
	const initialFields = stored?.fields ?? {};

	const availableTypes = useQuery(api.platform.telemetry.availableTypes, {});
	const targets = useQuery(
		api.platform.telemetry.vectorStatus,
		providerId ? { organizationId: active.id } : "skip",
	);
	const createProvider = useAction(api.platform.telemetryActions.create);
	const updateProvider = useAction(api.platform.telemetryActions.update);
	const testConnection = useAction(
		api.platform.telemetryActions.testConnection,
	);
	const testConnectionById = useAction(
		api.platform.telemetryActions.testConnectionById,
	);
	const reapplyWarning = useReapplyWarning();

	const values = useWatch({ control: form.control }) as TelemetryFormValues;
	const selectedType = availableTypes?.find(
		(type) => type.type === values.providerType,
	);
	const signals = toSignals(values.signals ?? "");
	const signalOptions = SIGNAL_OPTIONS.filter((option) =>
		option.signals.every((signal) => selectedType?.signals.includes(signal)),
	);
	const visible: CredentialField[] = visibleFields(
		selectedType?.credentialFields ?? [],
		signals,
	);
	visibleRef.current = visible;
	const changes = credentialChanges(
		{ ...telemetryDefaults(), ...values },
		visible,
		initialFields,
		!creating,
	);

	// Required credentials depend on the type and what it sends.
	const checkRequired = () => {
		const missing = missingFields(form.getValues(), visible, !creating);
		for (const field of missing) {
			form.setError(
				`fields.${field.key}`,
				{ type: "manual", message: field.message },
				{ shouldFocus: true },
			);
		}
		return missing.length === 0;
	};

	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const submit = async () => {
		if (!checkRequired()) return;
		const payload = telemetryPayload(form.getValues(), visible);
		const args = {
			...payload,
			providerType: payload.providerType as ProviderType,
		};
		let reapplied = false;
		let warning: string | undefined;
		setSaving(true);
		setSaveError(null);
		try {
			if (providerId) {
				const result = await updateProvider({
					telemetryProviderId: providerId,
					...args,
				});
				reapplied = result.reapplied;
				warning = await reapplyWarning(result.jobIds, targets);
			} else {
				await createProvider({ organizationId: active.id, ...args });
			}
		} catch (err) {
			const message = errorMessage(err);
			setSaveError(message);
			toast.error(
				creating
					? "Couldn't add the destination"
					: "Couldn't save the destination",
				{ description: message },
			);
			return;
		} finally {
			setSaving(false);
		}
		const agents =
			telemetryProviderId &&
			agentsUsingProvider(
				targets?.map((target) => ({
					name: target.name,
					telemetryProviderIds: target.providerIds,
				})),
				telemetryProviderId,
			);
		if (warning) {
			toast.warning("Destination saved", { description: warning });
		} else {
			toast.success(
				creating ? "Destination added" : "Destination saved",
				reapplied && agents
					? { description: `The Vector agent on ${agents} was re-applied.` }
					: undefined,
			);
		}
		router.push(LIST);
	};

	const runTest = async () => {
		if (
			!(await form.trigger(["providerType", "signals"], { shouldFocus: true }))
		)
			return null;
		const done = (result: { warning?: string }) =>
			result.warning ?? "Connection tested";
		if (providerId && !changes.any) {
			const signalsChanged =
				storedSignals !== undefined && values.signals !== storedSignals;
			return done(
				await testConnectionById({
					telemetryProviderId: providerId,
					...(signalsChanged ? { signals } : {}),
				}),
			);
		}
		if (!checkRequired()) return null;
		// The test takes the connection only: with the name and the enabled
		// flag the backend refuses the call as invalid arguments.
		const {
			name: _name,
			enabled: _enabled,
			...connection
		} = telemetryPayload(form.getValues(), visible);
		return done(
			await testConnection({
				organizationId: active.id,
				...connection,
				providerType: connection.providerType as ProviderType,
			}),
		);
	};

	const typeLabel = selectedType?.label ?? values.providerType;

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(submit)}
			>
				<FormBody>
					<FormGroup
						title="Destination"
						description={
							creating
								? "Where the logs and metrics go, and its name in Panara Cloud."
								: `${typeLabel}. The provider can't be changed; add another destination instead.`
						}
					>
						{creating ? (
							<FieldBlock
								control={form.control}
								name="providerType"
								label="Provider"
								wrapControl={false}
							>
								{(field, state) => (
									<Select
										value={field.value || null}
										onValueChange={(value) => {
											field.onChange(value ?? "");
											form.setValue("signals", "");
											form.setValue("fields", {});
											form.setValue("cleared", {});
											form.clearErrors();
										}}
									>
										<FormControl>
											<SelectTrigger
												ref={field.ref}
												onBlur={field.onBlur}
												aria-invalid={!!state.error}
												className="w-full"
											>
												<SelectValue placeholder="Choose a provider" />
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											{availableTypes?.map((type) => {
												const ProviderIcon =
													telemetryProviderIcons[
														type.type as keyof typeof telemetryProviderIcons
													];
												return (
													<SelectItem key={type.type} value={type.type}>
														<span className="flex items-center gap-2">
															{ProviderIcon ? (
																<ProviderIcon className="size-4 shrink-0" />
															) : null}
															{type.label}
														</span>
													</SelectItem>
												);
											})}
										</SelectContent>
									</Select>
								)}
							</FieldBlock>
						) : null}
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Production Loki"
							autoFocus={focusFirst}
						/>
						{selectedType ? (
							<ChoiceField
								control={form.control}
								name="signals"
								label="Sends"
								options={signalOptions.map(({ value, label }) => ({
									value,
									label,
								}))}
							/>
						) : null}
						<SwitchField
							control={form.control}
							name="enabled"
							label="Enabled"
							hint="Servers ship to this destination while it is on."
						/>
					</FormGroup>

					{selectedType && signals.length > 0 ? (
						<FormGroup
							title="Connection"
							description={
								creating
									? `Where ${typeLabel} takes the data, and the credentials Vector signs in with.`
									: "Saved credentials stay as they are while their fields are empty."
							}
						>
							{visible.map((credential) => (
								<CredentialInput
									key={credential.key}
									form={form}
									credential={credential}
									editing={!creating}
								/>
							))}
							<TestConnection
								run={runTest}
								values={[values.signals, values.fields, values.cleared]}
								disabledReason={
									changes.partial
										? "To test changed credentials, fill in every credential field, or undo the changes to test what is saved."
										: undefined
								}
							/>
						</FormGroup>
					) : null}
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add destination" : "Save"}
					cancelHref={LIST}
					saving={saving}
					error={saveError}
				/>
			</form>
		</Form>
	);
}

/** One credential field from the provider's list. A stored optional
    credential can be marked to clear on save. */
function CredentialInput({
	form,
	credential,
	editing,
}: {
	form: ReturnType<typeof useForm<TelemetryFormValues>>;
	credential: CredentialField;
	editing: boolean;
}) {
	const stored = editing && TOP_LEVEL_KEYS.has(credential.key);
	const clearing = !!useWatch({
		control: form.control,
		name: `cleared.${credential.key}`,
	});
	const secret = credential.type === "password";
	return (
		<FieldBlock
			control={form.control}
			name={`fields.${credential.key}`}
			label={sentenceLabel(credential.label)}
			optional={!credential.required}
			hint={
				clearing
					? "Cleared when you save."
					: stored
						? "Leave it empty to keep the saved value."
						: credential.helpText
			}
			addon={
				stored && !credential.required ? (
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							form.setValue(`cleared.${credential.key}`, !clearing, {
								shouldDirty: true,
							});
							form.setValue(`fields.${credential.key}`, "", {
								shouldDirty: true,
							});
						}}
					>
						{clearing ? "Undo" : "Clear"}
					</Button>
				) : undefined
			}
		>
			{(field) => (
				<Input
					{...field}
					value={field.value ?? ""}
					type={secret ? "password" : "text"}
					credential={secret}
					disabled={clearing}
					spellCheck={false}
					autoComplete={secret ? "new-password" : "off"}
					placeholder={
						clearing
							? "Cleared on save"
							: stored
								? "Saved"
								: credential.placeholder
					}
				/>
			)}
		</FieldBlock>
	);
}
