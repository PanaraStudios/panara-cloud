"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useAction } from "convex/react";
import copy from "copy-to-clipboard";
import { useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { CopyIcon, KeyIcon, WarningIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Form } from "@/components/ui/form";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import { IconTile } from "@/components/ui-kit/callout";
import {
	FieldRow,
	FormBar,
	FormBody,
	FormDisclosure,
	FormGroup,
	FormPageHeader,
	SelectField,
	SwitchField,
	TextField,
	useFirstFieldFocus,
} from "@/components/ui-kit/form";
import { CodeWell } from "@/components/ui-kit/primitives";
import {
	type ApiKeyFormValues,
	apiKeyDefaults,
	apiKeyFields,
	apiKeySchema,
	apiKeySummary,
	EXPIRATION_OPTIONS,
	LIMIT_FIELDS,
	REFILL_INTERVAL_OPTIONS,
	TIME_WINDOW_OPTIONS,
} from "@/lib/api-key-form";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization, useOrganizations } from "@/lib/organization";
import { useRouter } from "@/lib/router";

const LIST = "/settings/api-keys";
const FORM_ID = "api-key-form";

/** Settings › API keys › New key. The key is shown once, in a dialog, after
    it is created. */
export const AddApiKey = () => {
	const router = useRouter();
	const [showSuccessModal, setShowSuccessModal] = useState(false);
	const [newApiKey, setNewApiKey] = useState("");
	const [summary, setSummary] = useState("");
	const copyButton = useRef<HTMLButtonElement>(null);
	const example = `curl ${typeof window === "undefined" ? "" : window.location.origin}/api/v1/projects \\
  -H "x-api-key: $PANARA_CLOUD_KEY"`;
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const { active } = useOrganization();
	const organizations = useOrganizations();
	const createApiKey = useAction(api.platform.apiKeys.create);
	const focusFirst = useFirstFieldFocus(true);

	const form = useForm<ApiKeyFormValues>({
		defaultValues: apiKeyDefaults(active.id),
		resolver: standardSchemaResolver(apiKeySchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const [limits, setLimits] = useState(false);
	const rateLimitEnabled = useWatch({
		control: form.control,
		name: "rateLimitEnabled",
	});

	const onSubmit = async (values: ApiKeyFormValues) => {
		setSaving(true);
		setError(null);
		try {
			const now = Date.now();
			const data = await createApiKey(apiKeyFields(values, now));
			setNewApiKey(data.key);
			setSummary(apiKeySummary(values, now));
			setShowSuccessModal(true);
			form.reset();
		} catch (caught) {
			const message = errorMessage(caught) || "Failed to generate API key";
			setError(message);
			toast.error("Couldn't create the API key", { description: message });
		} finally {
			setSaving(false);
		}
	};

	// The first error may sit under "Limits": open it, then focus there.
	const onInvalid = (
		errors: Partial<Record<keyof ApiKeyFormValues, unknown>>,
	) => {
		const first = (Object.keys(errors) as (keyof ApiKeyFormValues)[])[0];
		if (!first || limits) return;
		if ((LIMIT_FIELDS as readonly string[]).includes(first)) {
			setLimits(true);
			setTimeout(() => form.setFocus(first), 60);
		}
	};

	return (
		<>
			<div className="flex w-full flex-col gap-6">
				<FormPageHeader
					backHref={LIST}
					backLabel="API keys"
					title="New API key"
					description="A key lets scripts and CI call the Panara Cloud API as you."
				/>
				<Form {...form}>
					<form
						id={FORM_ID}
						method="post"
						noValidate
						onSubmit={form.handleSubmit(onSubmit, onInvalid)}
					>
						<FormBody>
							<FormGroup
								title="Key"
								description="Its name in the list, where it works and how long it lasts."
							>
								<FieldRow>
									<TextField
										control={form.control}
										name="name"
										label="Name"
										placeholder="CI deploys"
										autoFocus={focusFirst}
									/>
									<TextField
										control={form.control}
										name="prefix"
										label="Prefix"
										optional
										placeholder="pnr"
										mono
										hint="Keys start with pnr_ unless you set your own."
									/>
								</FieldRow>
								<FieldRow>
									<SelectField
										control={form.control}
										name="organizationId"
										label="Organization"
										names="organization"
										placeholder="Choose an organization"
										options={(organizations ?? []).map((org) => ({
											value: org.id,
											label: org.name,
										}))}
										hint="The key can only reach this organization."
									/>
									<SelectField
										control={form.control}
										name="expiresIn"
										label="Expires"
										options={EXPIRATION_OPTIONS}
										hint="After this the key stops working."
									/>
								</FieldRow>
							</FormGroup>

							<SwitchField
								control={form.control}
								name="sandbox"
								label="Allow sandbox commands"
								hint="Lets the key run commands with internet access and copy files in this organization's sandboxes. Leave it off unless a script needs it."
							/>
							<FormDisclosure
								title="Limits"
								summary="A rate limit and a request quota. Without them the key shares the instance's rate limit."
								open={limits}
								onOpenChange={setLimits}
							>
								<SwitchField
									control={form.control}
									name="rateLimitEnabled"
									label="Rate limit"
									hint="Cap how many requests the key can make in a time window."
								/>
								{rateLimitEnabled ? (
									<FieldRow>
										<SelectField
											control={form.control}
											name="rateLimitTimeWindow"
											label="Time window"
											placeholder="Choose a window"
											options={TIME_WINDOW_OPTIONS}
										/>
										<TextField
											control={form.control}
											name="rateLimitMax"
											label="Maximum requests"
											inputMode="numeric"
											placeholder="100"
										/>
									</FieldRow>
								) : null}
								<FieldRow>
									<TextField
										control={form.control}
										name="remaining"
										label="Total requests"
										optional
										inputMode="numeric"
										placeholder="Unlimited"
										hint="A total the key can spend. Empty is unlimited."
									/>
								</FieldRow>
								<FieldRow>
									<TextField
										control={form.control}
										name="refillAmount"
										label="Refill amount"
										optional
										inputMode="numeric"
										placeholder="1000"
										hint="Added back to the total on each refill."
									/>
									<SelectField
										control={form.control}
										name="refillInterval"
										label="Refill every"
										optional
										placeholder="Never"
										options={REFILL_INTERVAL_OPTIONS}
									/>
								</FieldRow>
							</FormDisclosure>
						</FormBody>
						<FormBar
							form={form}
							formId={FORM_ID}
							creating
							submitLabel="Create key"
							cancelHref={LIST}
							saving={saving}
							error={error}
						/>
					</form>
				</Form>
			</div>

			<Dialog
				open={showSuccessModal}
				onOpenChange={(next) => {
					setShowSuccessModal(next);
					if (!next) router.push("/settings/api-keys");
				}}
			>
				{/* Focus starts on Copy: on the field it would select the key and
				    scroll it to its end. */}
				<DialogContent className="sm:max-w-lg" initialFocus={copyButton}>
					<DialogHeader className="flex-row items-center gap-3 pr-8">
						<IconTile icon={KeyIcon} tone="success" />
						<div className="flex min-w-0 flex-col gap-0.5">
							<DialogTitle>Copy your new key</DialogTitle>
							<DialogDescription>{summary}</DialogDescription>
						</div>
					</DialogHeader>
					<div className="flex flex-col gap-2">
						<InputGroup className="h-10">
							<InputGroupInput
								readOnly
								aria-label="API key"
								value={newApiKey}
								onFocus={(event) => event.currentTarget.select()}
								className="font-mono text-[13px]"
							/>
							<InputGroupAddon align="inline-end">
								<Button
									ref={copyButton}
									size="sm"
									variant="outline"
									onClick={() => {
										copy(newApiKey);
										toast.success("API key copied");
									}}
								>
									<CopyIcon data-icon="inline-start" />
									Copy
								</Button>
							</InputGroupAddon>
						</InputGroup>
						<p className="flex items-center gap-1.5 text-[13px] text-warning">
							<WarningIcon className="size-3.5 shrink-0" />
							Shown only this once. Store it in your CI secrets now.
						</p>
					</div>
					<div className="flex flex-col gap-1.5">
						<p className="font-medium text-[13px] text-muted-foreground">
							Try it
						</p>
						<CodeWell
							copyValue={example}
							className="whitespace-pre p-3 text-[13px]"
						>
							{example}
						</CodeWell>
					</div>
					<DialogFooter>
						<Button
							onClick={() => {
								setShowSuccessModal(false);
								router.push("/settings/api-keys");
							}}
						>
							I&apos;ve saved it
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};
