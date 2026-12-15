"use client";

import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { SettingsCard } from "@/components/account/shared";
import { AddIcon } from "@/components/glyphs";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
} from "@/components/ui/form";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { FieldNote, SectionActions } from "@/components/ui-kit/form";
import { authClient } from "@/lib/auth/client";
import { errorMessage } from "@/lib/auth/errors";
import {
	avatarSrc,
	getAvatarType,
	isUploadedAvatar,
	PRESET_AVATARS,
} from "@/lib/avatar-utils";
import { useRouter } from "@/lib/router";
import { getFallbackAvatarInitials } from "@/lib/utils";

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const UPLOAD_TYPES = "image/png,image/jpeg,image/gif,image/webp";

const profileSchema = z.object({
	image: z.string().optional(),
});

type Profile = z.infer<typeof profileSchema>;

// The profile form, reduced to the avatar: name, email, password, 2FA
// and passkeys are edited by the other cards on the account page.
export const ProfileForm = () => {
	const router = useRouter();
	const { data: session, isPending } = authClient.useSession();
	const currentUser = session?.user;
	const [isUpdating, setIsUpdating] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The picked file waits here (the form holds its preview) until saved.
	const pendingUpload = useRef<File | null>(null);
	const generateUploadUrl = useMutation(api.account.generateAvatarUploadUrl);
	const updateAvatar = useMutation(api.account.updateAvatar);

	const form = useForm<Profile>({
		defaultValues: {
			image: avatarSrc(currentUser?.image) || "",
		},
		resolver: zodResolver(profileSchema),
	});

	// The saved avatar replaces the choice only while nothing is picked here.
	const savedImage = avatarSrc(currentUser?.image) || "";
	useEffect(() => {
		if (!form.formState.isDirty) form.reset({ image: savedImage });
	}, [form, savedImage]);

	const onSubmit = async (values: Profile) => {
		setIsUpdating(true);
		setError(null);
		try {
			const file = values.image?.startsWith("data:")
				? pendingUpload.current
				: null;
			let storageId: string | undefined;
			if (file) {
				const response = await fetch(await generateUploadUrl(), {
					method: "POST",
					headers: { "Content-Type": file.type },
					body: file,
				});
				if (!response.ok) throw new Error("Upload failed");
				storageId = (await response.json()).storageId;
			}
			// Keeping the current uploaded image needs no update.
			if (storageId || !isUploadedAvatar(values.image)) {
				const result = await updateAvatar(
					storageId
						? { storageId: storageId as Id<"_storage"> }
						: { image: values.image || null },
				);
				if (result.error) throw new Error(result.error);
			}
			pendingUpload.current = null;
			form.reset(values);
			authClient.$store.notify("$sessionSignal");
			router.refresh();
			toast.success("Avatar saved");
		} catch (err) {
			const message = errorMessage(err);
			setError(message);
			toast.error("Couldn't save the avatar", { description: message });
		} finally {
			setIsUpdating(false);
		}
	};

	return (
		<div className="w-full">
			<SettingsCard title="Avatar" description="Pick one, or upload your own.">
				{isPending ? (
					<p className="py-3 text-muted-foreground text-sm">Loading…</p>
				) : (
					<Form {...form}>
						<form
							method="post"
							noValidate
							onSubmit={form.handleSubmit(onSubmit)}
							className="grid gap-4"
						>
							<div className="space-y-4">
								<FormField
									control={form.control}
									name="image"
									render={({ field }) => (
										<FormItem>
											<FormLabel className="sr-only">Avatar</FormLabel>
											<FormControl>
												<RadioGroup
													onValueChange={(e) => {
														field.onChange(e);
													}}
													defaultValue={getAvatarType(field.value)}
													value={getAvatarType(field.value)}
													className="flex flex-row flex-wrap gap-3 p-1"
												>
													<FormItem key="no-avatar">
														<FormLabel className="[&:has([data-checked])>.avatar-option]:ring-2 [&:has([data-checked])>.avatar-option]:ring-foreground [&:has([data-checked])>.avatar-option]:ring-offset-2 [&:has([data-checked])>.avatar-option]:ring-offset-background cursor-pointer">
															<FormControl>
																<RadioGroupItem
																	value=""
																	className="sr-only absolute!"
																/>
															</FormControl>

															<Avatar className="avatar-option size-10 rounded-full border border-border">
																<AvatarFallback className="text-xs">
																	{getFallbackAvatarInitials(
																		currentUser?.name ?? "",
																	)}
																</AvatarFallback>
															</Avatar>
														</FormLabel>
													</FormItem>
													<FormItem key="custom-upload">
														<FormLabel className="[&:has([data-checked])>.avatar-option]:ring-2 [&:has([data-checked])>.avatar-option]:ring-foreground [&:has([data-checked])>.avatar-option]:ring-offset-2 [&:has([data-checked])>.avatar-option]:ring-offset-background cursor-pointer">
															<FormControl>
																<RadioGroupItem
																	value="upload"
																	className="sr-only absolute!"
																/>
															</FormControl>
															<div
																className="avatar-option flex size-10 items-center justify-center overflow-hidden rounded-full border border-border border-dashed text-muted-foreground hover:text-foreground"
																onClick={() =>
																	document
																		.getElementById("avatar-upload")
																		?.click()
																}
															>
																{isUploadedAvatar(field.value) ? (
																	<img
																		src={field.value}
																		alt="Custom avatar"
																		className="h-full w-full object-cover rounded-full"
																	/>
																) : (
																	<AddIcon aria-hidden className="size-4" />
																)}
															</div>
															<input
																id="avatar-upload"
																type="file"
																accept={UPLOAD_TYPES}
																className="hidden"
																onChange={async (e) => {
																	const file = e.target.files?.[0];
																	if (file) {
																		if (file.size > MAX_UPLOAD_BYTES) {
																			form.setError("image", {
																				message:
																					"Choose an image of 2 MB or less",
																			});
																			return;
																		}
																		form.clearErrors("image");
																		pendingUpload.current = file;
																		const reader = new FileReader();
																		reader.onload = (event) => {
																			const result = event.target
																				?.result as string;
																			field.onChange(result);
																		};
																		reader.readAsDataURL(file);
																	}
																}}
															/>
														</FormLabel>
													</FormItem>
													{PRESET_AVATARS.map((image) => (
														<FormItem key={image}>
															<FormLabel className="[&:has([data-checked])>.avatar-option]:ring-2 [&:has([data-checked])>.avatar-option]:ring-foreground [&:has([data-checked])>.avatar-option]:ring-offset-2 [&:has([data-checked])>.avatar-option]:ring-offset-background cursor-pointer">
																<FormControl>
																	<RadioGroupItem
																		value={image}
																		className="sr-only absolute!"
																	/>
																</FormControl>

																<img
																	key={image}
																	src={image}
																	alt={`Avatar ${PRESET_AVATARS.indexOf(image) + 1}`}
																	className="avatar-option size-10 rounded-full border border-border"
																/>
															</FormLabel>
														</FormItem>
													))}
												</RadioGroup>
											</FormControl>
											<FieldNote hint="Your own image: PNG, JPEG, GIF or WebP, up to 2 MB." />
										</FormItem>
									)}
								/>
							</div>

							<SectionActions
								error={error}
								failureLabel="Couldn't save the avatar."
							>
								<Button
									type="submit"
									size="sm"
									isLoading={isUpdating}
									disabledReason={
										form.formState.isDirty ? undefined : "No changes"
									}
								>
									Save avatar
								</Button>
							</SectionActions>
						</form>
					</Form>
				)}
			</SettingsCard>
		</div>
	);
};
