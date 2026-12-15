"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Form } from "@/components/ui/form";
import { SegmentedToggle } from "@/components/ui/segmented-toggle";
import { FieldBlock, FormSaveError } from "@/components/ui-kit/form";
import { authClient, authResult } from "@/lib/auth/client";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";

const changeRoleSchema = z.object({
	role: z.enum(["member", "admin"], "Choose a role"),
});

type ChangeRoleSchema = z.infer<typeof changeRoleSchema>;

interface Props {
	memberId: string;
	currentRole: string;
	userEmail: string;
	asButton?: boolean;
}

const FORM_ID = "change-role-form";

/** One field, so a dialog: Member or Admin. The owner role can't be
    given. */
export const ChangeRole = ({
	memberId,
	currentRole,
	userEmail,
	asButton = false,
}: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	const { active } = useOrganization();
	const [isPending, setIsPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const initial = (
		currentRole === "admin" ? "admin" : "member"
	) as ChangeRoleSchema["role"];

	const form = useForm<ChangeRoleSchema>({
		defaultValues: { role: initial },
		resolver: standardSchemaResolver(changeRoleSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const role = useWatch({ control: form.control, name: "role" });

	useEffect(() => {
		if (isOpen) {
			form.reset({ role: initial });
			setError(null);
		}
	}, [form, initial, isOpen]);

	const onSubmit = async (data: ChangeRoleSchema) => {
		setIsPending(true);
		setError(null);
		await authResult(
			authClient.organization.updateMemberRole({
				memberId,
				role: data.role,
				organizationId: active.id,
			}),
		)
			.then(() => {
				toast.success("Role changed");
				setIsOpen(false);
			})
			.catch((caught) => {
				const message = errorMessage(caught);
				setError(message);
				toast.error("Couldn't change the role", { description: message });
			})
			.finally(() => setIsPending(false));
	};

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			{asButton ? (
				<DialogTrigger render={<Button variant="outline" />}>
					Change role
				</DialogTrigger>
			) : (
				<DialogTrigger
					role="menuitem"
					render={<DropdownMenuItem closeOnClick={false} />}
					nativeButton={false}
				>
					Change role
				</DialogTrigger>
			)}
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Change role</DialogTitle>
					<DialogDescription>
						For <strong className="font-medium">{userEmail}</strong>. The owner
						role can't be given to someone else.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						method="post"
						id={FORM_ID}
						noValidate
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex flex-col gap-5"
					>
						<FieldBlock
							control={form.control}
							name="role"
							label="Role"
							wrapControl={false}
							hint={
								role === "admin"
									? "Manages members and every setting."
									: "Sees only what they are granted."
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
						<FormSaveError error={error} label="Couldn't change the role." />
					</form>
				</Form>
				<DialogFooter>
					<Button
						type="button"
						variant="ghost"
						onClick={() => setIsOpen(false)}
					>
						Cancel
					</Button>
					<Button
						isLoading={isPending}
						form={FORM_ID}
						type="submit"
						disabledReason={form.formState.isDirty ? undefined : "No changes"}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
