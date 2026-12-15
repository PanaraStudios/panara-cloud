"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import {
	type Control,
	type UseFormReturn,
	useFieldArray,
	useForm,
	useWatch,
} from "react-hook-form";
import { MailIcon, NotificationsIcon, WebhookIcon } from "@/components/glyphs";
import {
	DiscordIcon,
	GotifyIcon,
	LarkIcon,
	MattermostIcon,
	NtfyIcon,
	PushoverIcon,
	ResendIcon,
	SlackIcon,
	TeamsIcon,
	TelegramIcon,
} from "@/components/icons/notification-icons";
import { Button } from "@/components/ui/button";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	FieldNote,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	SelectField,
	SwitchField,
	TestConnection,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { RemoveIcon } from "@/components/ui-kit/form-icons";
import { NotFoundState } from "@/components/ui-kit/primitives";
import {
	CHANNEL_FIELDS,
	type EventKey,
	NOTIFICATION_TYPES,
	type NotificationFormValues,
	type NotificationType,
	notificationDefaults,
	notificationPayload,
	notificationSchema,
	notificationValues,
	switchType,
	typedCredentials,
} from "@/lib/notification-form";
import { useOrganization } from "@/lib/organization";
import { useRouter } from "@/lib/router";

export const notificationsMap = {
	slack: {
		icon: <SlackIcon />,
		label: "Slack",
	},
	telegram: {
		icon: <TelegramIcon />,
		label: "Telegram",
	},
	discord: {
		icon: <DiscordIcon />,
		label: "Discord",
	},
	lark: {
		icon: <LarkIcon className="text-muted-foreground" />,
		label: "Lark",
	},
	teams: {
		icon: <TeamsIcon className="text-muted-foreground" />,
		label: "Microsoft Teams",
	},
	email: {
		icon: <MailIcon className="text-muted-foreground" />,
		label: "Email",
	},
	resend: {
		icon: <ResendIcon className="text-muted-foreground" />,
		label: "Resend",
	},
	gotify: {
		icon: <GotifyIcon />,
		label: "Gotify",
	},
	ntfy: {
		icon: <NtfyIcon />,
		label: "ntfy",
	},
	mattermost: {
		icon: <MattermostIcon />,
		label: "Mattermost",
	},
	pushover: {
		icon: <PushoverIcon />,
		label: "Pushover",
	},
	custom: {
		icon: <WebhookIcon className="text-muted-foreground" />,
		label: "Custom",
	},
} satisfies Record<NotificationType, { icon: React.ReactNode; label: string }>;

/** The type is a dropdown, each option with its logo: twelve are too many
    for a row of chips (docs/design.md, "Forms"). */
const TYPE_OPTIONS = NOTIFICATION_TYPES.map((key) => ({
	value: key,
	label: notificationsMap[key].label,
	icon: notificationsMap[key].icon,
}));

const LIST = "/settings/notifications";
const FORM_ID = "notification-form";

/** What the connection group says under its title, per type. */
const CONNECTION_NOTE: Record<NotificationType, string> = {
	slack: "The incoming webhook messages are posted to.",
	telegram: "The bot that sends the messages and the chat it posts in.",
	discord: "The channel webhook messages are posted to.",
	lark: "The bot webhook messages are posted to.",
	teams: "The channel webhook messages are posted to.",
	email: "The mail server that sends the messages, and who gets them.",
	resend: "The Resend account that sends the messages, and who gets them.",
	gotify: "The Gotify server and the app that posts the messages.",
	ntfy: "The ntfy server and the topic messages are published to.",
	mattermost: "The incoming webhook messages are posted to.",
	pushover: "The Pushover account and app that send the messages.",
	custom: "Your own endpoint, which gets each event as a POST request.",
};

const EVENTS: { key: EventKey; label: string; hint: string }[] = [
	{ key: "appDeploy", label: "App deployed", hint: "When an app is deployed." },
	{
		key: "appBuildError",
		label: "Build failed",
		hint: "When the build fails.",
	},
	{
		key: "databaseBackup",
		label: "Database backup",
		hint: "When a database backup is created.",
	},
	{
		key: "panelBackup",
		label: "Panel backup",
		hint: "When a Panara Cloud backup is created.",
	},
	{
		key: "volumeBackup",
		label: "Volume backup",
		hint: "When a volume backup is created.",
	},
	{
		key: "dockerCleanup",
		label: "Docker cleanup",
		hint: "When Docker cleanup is performed.",
	},
	{
		key: "panelRestart",
		label: "Panara Cloud restarted",
		hint: "When Panara Cloud is restarted.",
	},
];

/** Settings › Notifications › New or Edit channel. */
export function NotificationChannelPage({
	notificationId,
}: {
	notificationId?: string;
}) {
	const notification = useQuery(
		api.platform.notifications.get,
		notificationId
			? { notificationId: notificationId as Id<"notifications"> }
			: "skip",
	);
	const stored = useMemo(
		() => (notification ? notificationValues(notification) : null),
		[notification],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="Notifications"
				title={
					notificationId
						? "Edit notification channel"
						: "New notification channel"
				}
				description="Where Panara Cloud sends word of deploys, backups and restarts."
			/>
			{notificationId && notification === undefined ? (
				<FormSkeleton groups={3} />
			) : notificationId && notification === null ? (
				<NotFoundState
					icon={NotificationsIcon}
					noun="notification channel"
					backHref={LIST}
					backLabel="Back to notifications"
				/>
			) : (
				<NotificationFields notificationId={notificationId} stored={stored} />
			)}
		</div>
	);
}

function NotificationFields({
	notificationId,
	stored,
}: {
	notificationId?: string;
	stored: NotificationFormValues | null;
}) {
	const router = useRouter();
	const { active } = useOrganization();
	const creating = !notificationId;
	const focusFirst = useFirstFieldFocus(creating);
	const resolver = useMemo(
		() => standardSchemaResolver(notificationSchema(stored?.type)),
		[stored?.type],
	);
	const form = useForm<NotificationFormValues>({
		defaultValues: stored ?? notificationDefaults(),
		resolver,
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const type = useWatch({ control: form.control, name: "type" });
	// Editing the saved type: its secrets may stay empty to keep them.
	const keepsSecrets = !!stored && stored.type === type;

	// A live update of the saved channel is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const createNotification = useAction(api.platform.notifications.create);
	const updateNotification = useAction(api.platform.notifications.update);
	const testNotification = useAction(api.platform.notifications.test);

	const save = useFormSave<NotificationFormValues>({
		save: async (values) => {
			const { channel, credentials, events } = notificationPayload(values);
			if (notificationId) {
				await updateNotification({
					notificationId: notificationId as Id<"notifications">,
					name: values.name,
					channel,
					events,
					credentials: typedCredentials(credentials),
				});
			} else {
				await createNotification({
					organizationId: active.id,
					name: values.name,
					channel,
					events,
					credentials,
				});
			}
		},
		success: creating
			? "Notification channel created"
			: "Notification channel saved",
		failure: creating
			? "Couldn't create the notification channel"
			: "Couldn't save the notification channel",
		onSaved: () => router.push(LIST),
	});

	const watched = useWatch({ control: form.control });
	const tested = CHANNEL_FIELDS[type].map((key) => watched[key]);
	const sendTest = async () => {
		const fields = [...CHANNEL_FIELDS[form.getValues("type")]];
		if (!(await form.trigger(fields, { shouldFocus: true }))) return null;
		const values = form.getValues();
		const { channel, credentials } = notificationPayload(values);
		await testNotification(
			notificationId
				? {
						notificationId: notificationId as Id<"notifications">,
						channel,
						credentials: typedCredentials(credentials),
					}
				: {
						organizationId: active.id,
						channel,
						credentials: typedCredentials(credentials),
					},
		);
		return `Test message sent to ${notificationsMap[values.type].label}`;
	};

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
						title="Channel"
						description="The service messages go to, and the name it has in this list."
					>
						<SelectField
							control={form.control}
							name="type"
							label="Type"
							options={TYPE_OPTIONS}
							onChange={(next) =>
								form.reset(
									switchType(
										form.getValues(),
										next as NotificationType,
										stored,
									),
									{ keepDefaultValues: true },
								)
							}
						/>
						<TextField
							control={form.control}
							name="name"
							label="Name"
							placeholder="Deploys to #ops"
							autoFocus={focusFirst}
						/>
					</FormGroup>

					<FormGroup title="Connection" description={CONNECTION_NOTE[type]}>
						<ChannelFields
							form={form}
							type={type}
							keepsSecrets={keepsSecrets}
						/>
						<TestConnection
							label="Send test"
							run={sendTest}
							values={[type, tested]}
						/>
					</FormGroup>

					<FormGroup
						title="Events"
						description="What gets sent to this channel."
					>
						{EVENTS.map((event) => (
							<SwitchField
								key={event.key}
								control={form.control}
								name={event.key}
								label={event.label}
								hint={event.hint}
							/>
						))}
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Create channel" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}

type Form = UseFormReturn<NotificationFormValues>;
type SecretName =
	| "webhookUrl"
	| "botToken"
	| "password"
	| "apiKey"
	| "appToken"
	| "accessToken"
	| "userKey"
	| "apiToken";

/** A credential: written, never read back. Editing the saved type, it is
    empty with "Saved" and keeps the stored value unless something is typed. */
function SecretField({
	control,
	name,
	label,
	noun,
	placeholder,
	keepsSecrets,
	optional,
	hint,
}: {
	control: Control<NotificationFormValues>;
	name: SecretName;
	label: string;
	/** What "the saved …" calls it in the hint. */
	noun: string;
	placeholder: string;
	keepsSecrets: boolean;
	optional?: boolean;
	hint?: string;
}) {
	return (
		<TextField
			control={control}
			name={name}
			label={label}
			type="password"
			optional={optional}
			placeholder={keepsSecrets ? "Saved" : placeholder}
			hint={
				keepsSecrets
					? `Leave it empty to keep the saved ${noun}.`
					: (hint ?? "Stored encrypted; it is never shown again.")
			}
		/>
	);
}

function ChannelFields({
	form,
	type,
	keepsSecrets,
}: {
	form: Form;
	type: NotificationType;
	keepsSecrets: boolean;
}) {
	const control = form.control;
	const priority = useWatch({ control, name: "priority" });
	const webhook = (placeholder: string, hint?: string) => (
		<SecretField
			control={control}
			name="webhookUrl"
			label="Webhook URL"
			noun="webhook URL"
			placeholder={placeholder}
			keepsSecrets={keepsSecrets}
			hint={hint}
		/>
	);
	const decoration = (
		<SwitchField
			control={control}
			name="decoration"
			label="Decoration"
			hint="Add emojis to the message."
		/>
	);
	switch (type) {
		case "slack":
			return (
				<>
					{webhook("https://hooks.slack.com/services/…")}
					<TextField
						control={control}
						name="channel"
						label="Channel"
						optional
						placeholder="#deploys"
						hint="Empty posts to the channel the webhook belongs to."
					/>
				</>
			);
		case "telegram":
			return (
				<>
					<SecretField
						control={control}
						name="botToken"
						label="Bot token"
						noun="bot token"
						placeholder="6660491268:AAFMGmajZOVewpMNZCgJr5H7cpXpoZPgvXw"
						keepsSecrets={keepsSecrets}
					/>
					<FieldRow>
						<TextField
							control={control}
							name="chatId"
							label="Chat ID"
							placeholder="431231869"
							mono
						/>
						<TextField
							control={control}
							name="messageThreadId"
							label="Message thread ID"
							optional
							placeholder="11"
							mono
							hint="Posts to one topic of a group."
						/>
					</FieldRow>
				</>
			);
		case "discord":
			return (
				<>
					{webhook("https://discord.com/api/webhooks/…")}
					{decoration}
				</>
			);
		case "lark":
			return webhook("https://open.larksuite.com/open-apis/bot/v2/hook/…");
		case "teams":
			return webhook(
				"https://example.webhook.office.com/webhookb2/…",
				"From an Incoming Webhook in the channel's settings. Stored encrypted; it is never shown again.",
			);
		case "email":
			return (
				<>
					<FieldRow>
						<TextField
							control={control}
							name="smtpServer"
							label="SMTP server"
							placeholder="smtp.example.com"
							mono
						/>
						<TextField
							control={control}
							name="smtpPort"
							label="SMTP port"
							placeholder="587"
							inputMode="numeric"
						/>
					</FieldRow>
					<FieldRow>
						<TextField
							control={control}
							name="username"
							label="Username"
							placeholder="ops@example.com"
						/>
						<SecretField
							control={control}
							name="password"
							label="Password"
							noun="password"
							placeholder=""
							keepsSecrets={keepsSecrets}
						/>
					</FieldRow>
					<TextField
						control={control}
						name="fromAddress"
						label="From address"
						placeholder="alerts@example.com"
					/>
					<AddressList form={form} />
				</>
			);
		case "resend":
			return (
				<>
					<SecretField
						control={control}
						name="apiKey"
						label="API key"
						noun="API key"
						placeholder="re_…"
						keepsSecrets={keepsSecrets}
					/>
					<TextField
						control={control}
						name="fromAddress"
						label="From address"
						placeholder="alerts@example.com"
						hint="An address on a domain verified in Resend."
					/>
					<AddressList form={form} />
				</>
			);
		case "gotify":
			return (
				<>
					<TextField
						control={control}
						name="serverUrl"
						label="Server URL"
						placeholder="https://gotify.example.com"
						mono
					/>
					<FieldRow>
						<SecretField
							control={control}
							name="appToken"
							label="App token"
							noun="app token"
							placeholder=""
							keepsSecrets={keepsSecrets}
						/>
						<TextField
							control={control}
							name="priority"
							label="Priority"
							inputMode="numeric"
							placeholder="5"
							hint="From 1 to 10; higher is more urgent."
						/>
					</FieldRow>
					{decoration}
				</>
			);
		case "ntfy":
			return (
				<>
					<FieldRow>
						<TextField
							control={control}
							name="serverUrl"
							label="Server URL"
							placeholder="https://ntfy.sh"
							mono
						/>
						<TextField
							control={control}
							name="topic"
							label="Topic"
							placeholder="deployments"
							mono
						/>
					</FieldRow>
					<FieldRow>
						<SecretField
							control={control}
							name="accessToken"
							label="Access token"
							noun="access token"
							placeholder="Public topic"
							optional
							keepsSecrets={keepsSecrets}
							hint="Only for a protected topic. Stored encrypted; it is never shown again."
						/>
						<TextField
							control={control}
							name="priority"
							label="Priority"
							inputMode="numeric"
							placeholder="3"
							hint="From 1 to 5; higher is more urgent."
						/>
					</FieldRow>
				</>
			);
		case "mattermost":
			return (
				<>
					{webhook("https://mattermost.example.com/hooks/…")}
					<FieldRow>
						<TextField
							control={control}
							name="channel"
							label="Channel"
							optional
							placeholder="deployments"
							hint="Without the #. Empty posts to the webhook's channel."
						/>
						<TextField
							control={control}
							name="username"
							label="Username"
							optional
							placeholder="Panara Cloud"
							hint="The name the messages are posted under."
						/>
					</FieldRow>
				</>
			);
		case "pushover":
			return (
				<>
					<FieldRow>
						<SecretField
							control={control}
							name="userKey"
							label="User key"
							noun="user key"
							placeholder=""
							keepsSecrets={keepsSecrets}
						/>
						<SecretField
							control={control}
							name="apiToken"
							label="API token"
							noun="API token"
							placeholder=""
							keepsSecrets={keepsSecrets}
						/>
					</FieldRow>
					<FieldRow>
						<TextField
							control={control}
							name="priority"
							label="Priority"
							inputMode="numeric"
							placeholder="0"
							hint="From -2, silent, to 2, which repeats until acknowledged."
						/>
					</FieldRow>
					{priority.trim() === "2" ? (
						<FieldRow>
							<TextField
								control={control}
								name="retry"
								label="Retry every"
								inputMode="numeric"
								placeholder="30"
								hint="Seconds between repeats, 30 or more."
							/>
							<TextField
								control={control}
								name="expire"
								label="Stop after"
								inputMode="numeric"
								placeholder="3600"
								hint="Seconds to keep repeating, up to 10800 (3 hours)."
							/>
						</FieldRow>
					) : null}
				</>
			);
		case "custom":
			return (
				<>
					<TextField
						control={control}
						name="endpoint"
						label="Webhook URL"
						placeholder="https://api.example.com/webhook"
						mono
						hint="Each event is sent here as a POST request."
					/>
					<HeaderList form={form} keepsSecrets={keepsSecrets} />
				</>
			);
	}
}

/** Who gets the mail: one address per row, at least one. */
function AddressList({ form }: { form: Form }) {
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "toAddresses",
	});
	const rootError =
		form.formState.errors.toAddresses?.root?.message ??
		form.formState.errors.toAddresses?.message;
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<span className="font-medium text-sm leading-none">Send to</span>
			{fields.map((row, index) => (
				<FormField
					key={row.id}
					control={form.control}
					name={`toAddresses.${index}.address`}
					render={({ field }) => (
						<FormItem className="flex min-w-0 flex-col gap-2 space-y-0">
							<FormLabel className="sr-only">Address {index + 1}</FormLabel>
							<div className="flex min-w-0 items-start gap-2">
								<FormControl>
									<Input
										{...field}
										placeholder="ops@example.com"
										autoComplete="off"
										spellCheck={false}
										className="min-w-0 flex-1"
									/>
								</FormControl>
								<Button
									type="button"
									variant="outline"
									size="icon-lg"
									aria-label={`Remove address ${index + 1}`}
									title="Remove address"
									disabled={fields.length === 1}
									onClick={() => remove(index)}
								>
									<RemoveIcon />
								</Button>
							</div>
							<FieldNote />
						</FormItem>
					)}
				/>
			))}
			{rootError ? (
				<p className="text-[13px] text-destructive">{rootError}</p>
			) : null}
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="w-fit"
				onClick={() => append({ address: "" })}
			>
				Add address
			</Button>
		</div>
	);
}

/** Headers sent with each request. They are credentials: editing, the saved
    ones are not shown, and any typed here replace them. */
function HeaderList({
	form,
	keepsSecrets,
}: {
	form: Form;
	keepsSecrets: boolean;
}) {
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "headers",
	});
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<span className="flex items-center gap-1.5 font-medium text-sm leading-none">
				Headers
				<span className="font-normal text-muted-foreground">Optional</span>
			</span>
			{fields.map((row, index) => (
				<div key={row.id} className="flex min-w-0 items-start gap-2">
					<Input
						{...form.register(`headers.${index}.key`)}
						aria-label={`Header ${index + 1} name`}
						placeholder="Authorization"
						autoComplete="off"
						spellCheck={false}
						className="min-w-0 flex-1 font-mono text-[13px] md:text-[13px]"
					/>
					<Input
						{...form.register(`headers.${index}.value`)}
						aria-label={`Header ${index + 1} value`}
						placeholder="Bearer …"
						autoComplete="off"
						spellCheck={false}
						className="min-w-0 flex-[2] font-mono text-[13px] md:text-[13px]"
					/>
					<Button
						type="button"
						variant="outline"
						size="icon-lg"
						aria-label={`Remove header ${index + 1}`}
						title="Remove header"
						onClick={() => remove(index)}
					>
						<RemoveIcon />
					</Button>
				</div>
			))}
			<p className="text-[13px] text-muted-foreground leading-snug">
				{keepsSecrets
					? "The saved headers are kept unless you add new ones, which replace them."
					: "Sent with each request, such as Authorization. Stored encrypted."}
			</p>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="w-fit"
				onClick={() => append({ key: "", value: "" })}
			>
				Add header
			</Button>
		</div>
	);
}
