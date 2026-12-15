import { z } from "zod";

export const MIN_PASSWORD_LENGTH = 12;
/** "Send with" the panel's own email settings. */
export const BUILT_IN_PROVIDER = "built-in";

export const inviteMemberSchema = z
	.object({
		mode: z.enum(["invitation", "credentials"]),
		email: z
			.string()
			.trim()
			.min(1, "Enter their email address")
			.email("Enter an email address, such as name@example.com"),
		role: z.enum(["member", "admin"]),
		notificationId: z.string(),
		password: z.string(),
		confirmPassword: z.string(),
	})
	.superRefine((value, ctx) => {
		if (value.mode !== "credentials") return;
		const issue = (path: string, message: string) =>
			ctx.addIssue({ code: "custom", path: [path], message });
		if (!value.password) issue("password", "Enter a password for them");
		else if (value.password.length < MIN_PASSWORD_LENGTH)
			issue("password", `Use at least ${MIN_PASSWORD_LENGTH} characters`);
		if (!value.confirmPassword)
			issue("confirmPassword", "Type the password again");
		else if (value.password && value.password !== value.confirmPassword)
			issue("confirmPassword", "The two passwords don't match");
	});

export type InviteMemberValues = z.infer<typeof inviteMemberSchema>;

export const inviteMemberDefaults: InviteMemberValues = {
	mode: "invitation",
	email: "",
	role: "member",
	notificationId: BUILT_IN_PROVIDER,
	password: "",
	confirmPassword: "",
};

/** The email provider an invitation is sent with: one of the organization's
    email channels, or none for the built-in sender. */
export function invitationProvider<Id extends string>(
	chosen: string,
	providers: readonly { _id: Id }[] | undefined,
): Id | undefined {
	return providers?.find((provider) => provider._id === chosen)?._id;
}
