"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useAction, useQuery } from "convex/react";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { CopyLinkField, useEmailEnabled } from "@/components/email/copy-link";
import { KeyIcon, LinkIcon, SuccessIcon } from "@/components/glyphs";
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
import { SegmentedToggle } from "@/components/ui/segmented-toggle";
import {
	ChoiceField,
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	SelectField,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { AccessDeniedState } from "@/components/ui-kit/primitives";
import {
	BUILT_IN_PROVIDER,
	type InviteMemberValues,
	invitationProvider,
	inviteMemberDefaults,
	inviteMemberSchema,
} from "@/lib/invite-member-form";
import { useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";

const MEMBERS = "/settings/members";
const FORM_ID = "invite-member-form";

const MODES = [
	{ value: "invitation", label: "Invitation link", icon: LinkIcon },
	{ value: "credentials", label: "Initial password", icon: KeyIcon },
] as const;

type Created = {
	email: string;
	url: string;
	emailed: boolean;
	emailError: string | null;
};

/** `/settings/members/invite`: a new member, by an invitation link they
    accept or with a password set now. */
export function InviteMemberPage() {
	const permissions = usePermissions();
	const { active } = useOrganization();
	if (!permissions.member.create) {
		return (
			<AccessDeniedState
				what="invitations"
				backHref={MEMBERS}
				backLabel="Back to members"
			/>
		);
	}
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={MEMBERS}
				backLabel="Members"
				title="Invite member"
				description={`They join ${active.name}. Choose their project access after they accept.`}
			/>
			<InviteMemberForm />
		</div>
	);
}

function InviteMemberForm() {
	const router = useRouter();
	const { active } = useOrganization();
	const focusFirst = useFirstFieldFocus(true);
	const notifications = useQuery(api.platform.notifications.list, {
		organizationId: active.id,
	});
	const emailProviders = notifications?.filter(
		(notification) =>
			notification.channel.type === "email" ||
			notification.channel.type === "resend",
	);
	const emailEnabled = useEmailEnabled();
	const inviteMember = useAction(api.users.invite);
	const createUserWithCredentials = useAction(api.users.createWithCredentials);
	const [created, setCreated] = useState<Created | null>(null);

	const form = useForm<InviteMemberValues>({
		defaultValues: inviteMemberDefaults,
		resolver: standardSchemaResolver(inviteMemberSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const [mode, role] = useWatch({
		control: form.control,
		name: ["mode", "role"],
	});

	const save = useFormSave<InviteMemberValues>({
		save: async (values) => {
			const email = values.email.toLowerCase();
			if (values.mode === "credentials") {
				await createUserWithCredentials({
					organizationId: active.id,
					email,
					password: values.password,
					role: values.role,
				});
				form.reset(values);
				router.push(MEMBERS);
				return;
			}
			const result = await inviteMember({
				organizationId: active.id,
				email,
				role: values.role,
				notificationId: invitationProvider(
					values.notificationId,
					emailProviders,
				),
			});
			// The link stays on screen, emailed or not, so it can always be
			// handed over directly.
			form.reset(values);
			setCreated({ email, ...result });
		},
		success: (values) => ({
			title:
				values.mode === "credentials"
					? "User created with initial credentials"
					: "Invitation created",
		}),
		failure:
			mode === "credentials"
				? "Couldn't create the member"
				: "Couldn't create the invitation",
	});

	return (
		<>
			<Form {...form}>
				<form
					id={FORM_ID}
					method="post"
					noValidate
					onSubmit={form.handleSubmit(save.submit)}
				>
					<FormBody>
						<FormGroup
							title="Member"
							description="The address they sign in with, and what they can reach."
						>
							<TextField
								control={form.control}
								name="email"
								label="Email"
								autoFocus={focusFirst}
								autoComplete="off"
								inputMode="email"
								placeholder="name@example.com"
							/>
							<FieldBlock
								control={form.control}
								name="role"
								label="Role"
								wrapControl={false}
								hint={
									role === "admin"
										? "Sees and manages everything in this organization."
										: "Sees only the projects you grant."
								}
							>
								{(field) => (
									<div>
										<SegmentedToggle
											aria-label="Role"
											value={field.value}
											onValueChange={field.onChange}
											items={[
												{ value: "member", label: "Member" },
												{ value: "admin", label: "Admin" },
											]}
										/>
									</div>
								)}
							</FieldBlock>
						</FormGroup>
						<FormGroup
							title="Sign-in"
							description="How they get in the first time."
						>
							<ChoiceField
								control={form.control}
								name="mode"
								label="How they get in"
								options={MODES}
								onChange={() =>
									form.clearErrors(["password", "confirmPassword"])
								}
								hint={(value) =>
									value === "credentials"
										? "You set a password now and share it securely."
										: emailEnabled === false
											? "You copy the link and send it. They set their own password."
											: "It is emailed to them, and you can copy the link too. They set their own password."
								}
							/>
							{mode === "invitation" &&
							emailEnabled !== false &&
							(emailProviders?.length ?? 0) > 0 ? (
								<SelectField
									control={form.control}
									name="notificationId"
									label="Send with"
									names="email"
									options={[
										{
											value: BUILT_IN_PROVIDER,
											label: "Panara Cloud (built-in)",
										},
										...(emailProviders ?? []).map((provider) => ({
											value: provider._id,
											label: provider.name,
										})),
									]}
								/>
							) : null}
							{mode === "invitation" && emailEnabled === false ? (
								<p className="text-[13px] text-muted-foreground leading-snug">
									No email provider is set up, so nothing is emailed.{" "}
									<Link
										href="/settings/email"
										className="font-medium text-foreground underline-offset-4 hover:underline"
									>
										Set up email
									</Link>
								</p>
							) : null}
							{mode === "credentials" ? (
								<FieldRow>
									<TextField
										control={form.control}
										name="password"
										label="Password"
										type="password"
										hint="At least 12 characters."
									/>
									<TextField
										control={form.control}
										name="confirmPassword"
										label="Confirm"
										type="password"
									/>
								</FieldRow>
							) : null}
						</FormGroup>
					</FormBody>
					<FormBar
						form={form}
						formId={FORM_ID}
						creating
						submitLabel={
							mode === "credentials"
								? "Add member"
								: emailEnabled === false
									? "Create invitation link"
									: "Send invitation"
						}
						failureLabel={
							mode === "credentials"
								? "Couldn't create the member."
								: "Couldn't create the invitation."
						}
						cancelHref={MEMBERS}
						saving={save.saving}
						error={save.error}
					/>
				</form>
			</Form>
			<InvitationCreated
				created={created}
				onInviteAnother={() => {
					setCreated(null);
					form.reset(inviteMemberDefaults);
				}}
				onDone={() => router.push(MEMBERS)}
			/>
		</>
	);
}

/** The link of an invitation just made, to copy before leaving. */
function InvitationCreated({
	created,
	onInviteAnother,
	onDone,
}: {
	created: Created | null;
	onInviteAnother: () => void;
	onDone: () => void;
}) {
	return (
		<Dialog
			open={created !== null}
			onOpenChange={(open) => {
				if (!open) onDone();
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<SuccessIcon className="size-4 text-success" />
						Invitation created
					</DialogTitle>
					<DialogDescription>
						{created?.emailError
							? `The invitation was created, but the email could not be sent (${created.emailError}). Send the link to ${created.email} yourself.`
							: created?.emailed
								? `We emailed an invitation to ${created.email}. You can also send them this link yourself.`
								: `Send this link to ${created?.email} yourself, over chat or email. Anyone with it can join as that address, so share it privately.`}
					</DialogDescription>
				</DialogHeader>
				{created ? (
					<CopyLinkField url={created.url} label="Invitation link" />
				) : null}
				<p className="text-[13px] text-muted-foreground">
					Expires in 48 hours · you can copy it again from the members list
				</p>
				<DialogFooter className="sm:justify-between">
					<Button variant="ghost" onClick={onInviteAnother}>
						Invite another
					</Button>
					<Button variant="outline" onClick={onDone}>
						Done
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
