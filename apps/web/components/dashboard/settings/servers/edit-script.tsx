"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { CodeIcon } from "@/components/glyphs";
import { AlertBlock } from "@/components/shared/alert-block";
import { CodeEditor } from "@/components/shared/code-editor";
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
import { FieldBlock, FormSaveError } from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { useWaitForOp } from "./host-jobs";

interface Props {
	serverId: string;
}

const schema = z.object({
	command: z
		.string()
		.min(1, "Enter the script to run, or reset it to the default"),
});

type Schema = z.infer<typeof schema>;

const FORM_ID = "edit-setup-script-form";

const PLACEHOLDER = `set -e
echo "Hello world"`;

/** One field, so a dialog: the script setup runs on the server. Saving
    the unchanged default stores nothing, so the server keeps following
    future defaults. */
export const EditScript = ({ serverId }: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	const id = serverId as Id<"servers">;
	const customScript = useQuery(
		api.servers.getSetupScript,
		serverId && isOpen ? { serverId: id } : "skip",
	);
	const setSetupScript = useMutation(api.servers.setSetupScript);
	const requestDefault = useMutation(api.servers.requestDefaultSetupScript);
	const waitForOp = useWaitForOp();
	const [isPending, setIsPending] = useState(false);
	const [defaultCommand, setDefaultCommand] = useState<string | undefined>();

	useEffect(() => {
		if (!serverId || !isOpen || defaultCommand !== undefined) return;
		let cancelled = false;
		requestDefault({ serverId: id })
			.then((jobId) => waitForOp<string>(jobId))
			.then((script) => {
				if (!cancelled) setDefaultCommand(script);
			})
			.catch((error) => {
				if (!cancelled) {
					toast.error("Error loading the default script", {
						description: errorMessage(error),
					});
				}
			});
		return () => {
			cancelled = true;
		};
	}, [serverId, id, isOpen, defaultCommand, requestDefault, waitForOp]);

	const [error, setError] = useState<string | null>(null);
	const form = useForm<Schema>({
		defaultValues: {
			command: "",
		},
		resolver: standardSchemaResolver(schema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	useEffect(() => {
		if (customScript !== undefined) {
			form.reset({
				command: customScript || defaultCommand,
			});
		}
	}, [customScript, defaultCommand]);

	const onSubmit = async (formData: Schema) => {
		setIsPending(true);
		setError(null);
		await setSetupScript({
			serverId: id,
			// Saving the unchanged default keeps following future defaults.
			script: formData.command === defaultCommand ? "" : formData.command,
		})
			.then(() => {
				toast.success("Setup script saved");
				form.reset(formData);
			})
			.catch((caught) => {
				const message = errorMessage(caught);
				setError(message);
				toast.error("Couldn't save the setup script", {
					description: message,
				});
			})
			.finally(() => setIsPending(false));
	};

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				if (!open) setError(null);
			}}
		>
			<DialogTrigger render={<Button variant="outline" />}>
				<CodeIcon data-icon="inline-start" />
				Edit setup script
			</DialogTrigger>
			<DialogContent className="flex max-h-[90vh] flex-col sm:max-w-4xl">
				<DialogHeader>
					<DialogTitle>Setup script</DialogTitle>
					<DialogDescription>
						The script that installs everything the server needs to deploy
						applications. Run setup again to apply it.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						method="post"
						id={FORM_ID}
						noValidate
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex min-h-0 flex-col gap-5 overflow-y-auto"
					>
						<AlertBlock type="warning">
							Change this script only if you know what it does: a broken script
							can leave the server unable to deploy.
						</AlertBlock>
						<FieldBlock
							control={form.control}
							name="command"
							label="Script"
							hint={
								defaultCommand === undefined
									? "Loading the default script from the server…"
									: "A shell script. Reset to default brings back the one Panara Cloud ships."
							}
						>
							{(field) => (
								<CodeEditor
									language="shell"
									wrapperClassName="h-[min(35rem,55vh)] font-mono"
									placeholder={PLACEHOLDER}
									value={field.value}
									onChange={field.onChange}
									onBlur={field.onBlur}
								/>
							)}
						</FieldBlock>
						<FormSaveError
							error={error}
							label="Couldn't save the setup script."
						/>
					</form>
				</Form>
				<DialogFooter className="sm:justify-between">
					<Button
						type="button"
						variant="outline"
						disabledReason={
							defaultCommand === undefined
								? "Loading the default script…"
								: undefined
						}
						onClick={() => {
							form.reset({
								command: defaultCommand || "",
							});
						}}
					>
						Reset to default
					</Button>
					<div className="flex flex-col-reverse gap-2 sm:flex-row">
						<Button
							type="button"
							variant="ghost"
							onClick={() => setIsOpen(false)}
						>
							Cancel
						</Button>
						<Button isLoading={isPending} form={FORM_ID} type="submit">
							Save
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
