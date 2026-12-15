"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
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
import { Form } from "@/components/ui/form";
import {
	FormSaveError,
	SelectField,
	SwitchField,
	useFormSave,
} from "@/components/ui-kit/form";
import { rendersNativeButton } from "@/lib/native-button";
import { useOrganization } from "@/lib/organization";

// Without a registry the agent keeps rollback images as local tags on the
// server that built them, which is enough for single-node setups.
const formSchema = z.object({
	rollbackActive: z.boolean(),
	rollbackRegistryId: z.string(),
});

type FormValues = z.infer<typeof formSchema>;

const NO_REGISTRY = "none";

const FORM_ID = "rollback-settings-form";

interface Props {
	applicationId: string;
	children?: React.ReactNode;
}

/** Two fields, so a dialog: whether rollbacks are kept, and where. */
export const ShowRollbackSettings = ({ applicationId, children }: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	const { active, canManage } = useOrganization();
	const app = useQuery(
		api.applications.applications.get,
		applicationId
			? { applicationId: applicationId as Id<"applications"> }
			: "skip",
	);
	const stored = useMemo<FormValues | null>(
		() =>
			app
				? {
						rollbackActive: app.rollback.enabled,
						rollbackRegistryId: app.rollback.registryId || NO_REGISTRY,
					}
				: null,
		[app],
	);

	const saveRollbackSettings = useMutation(
		api.applications.applications.saveRollbackSettings,
	);

	const registryRows = useQuery(
		api.sources.registries.list,
		isOpen && canManage ? { organizationId: active.id } : "skip",
	);
	const registryOptions = [
		{ value: NO_REGISTRY, label: "None" },
		...(registryRows ?? []).map((registry) => ({
			value: registry._id as string,
			label: registry.registryName,
		})),
	];

	const form = useForm<FormValues>({
		resolver: standardSchemaResolver(formSchema),
		defaultValues: stored ?? {
			rollbackActive: false,
			rollbackRegistryId: NO_REGISTRY,
		},
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const rollbackActive = useWatch({
		control: form.control,
		name: "rollbackActive",
	});

	// The saved settings replace the values only while nothing is changed.
	const seen = useRef<FormValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const save = useFormSave<FormValues>({
		save: async (data) => {
			await saveRollbackSettings({
				applicationId: applicationId as Id<"applications">,
				enabled: data.rollbackActive,
				registryId:
					data.rollbackRegistryId === NO_REGISTRY || !data.rollbackRegistryId
						? undefined
						: (data.rollbackRegistryId as Id<"registries">),
			});
			form.reset(data);
		},
		success: "Rollback settings updated",
		failure: "Couldn't update the rollback settings",
		onSaved: () => setIsOpen(false),
	});

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				if (!open && stored) form.reset(stored);
			}}
		>
			<DialogTrigger
				render={children as React.ReactElement}
				nativeButton={rendersNativeButton(children)}
			/>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Rollback settings</DialogTitle>
					<DialogDescription>
						Keeps the image of each deployment so you can go back to it. Uses
						more disk; cleaning the Docker cache removes the saved images.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						method="post"
						id={FORM_ID}
						noValidate
						onSubmit={form.handleSubmit(save.submit)}
						className="flex flex-col gap-5"
					>
						<SwitchField
							control={form.control}
							name="rollbackActive"
							label="Enable rollbacks"
							hint="Each deployment's image is kept, so you can roll back to it."
						/>
						{rollbackActive ? (
							<SelectField
								control={form.control}
								name="rollbackRegistryId"
								label="Rollback registry"
								optional
								names="registry"
								options={registryOptions}
								hint="Without a registry, rollback images stay on the server that built them; pick one when the service runs on several nodes."
							/>
						) : null}
						<FormSaveError
							error={save.error}
							label="Couldn't update the rollback settings."
						/>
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
						type="submit"
						form={FORM_ID}
						isLoading={save.saving}
						disabledReason={form.formState.isDirty ? undefined : "No changes"}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
