"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useAction } from "convex/react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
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
import { rendersNativeButton } from "@/lib/native-button";
import { hostId, useHostSnapshot, useWaitForJob } from "../servers/host-jobs";

const schema = z.object({
	env: z.string(),
});

type Schema = z.infer<typeof schema>;

interface Props {
	children?: React.ReactNode;
	serverId?: string;
}

const FORM_ID = "traefik-env-form";

const PLACEHOLDER = `TRAEFIK_CERTIFICATESRESOLVERS_LETSENCRYPT_ACME_EMAIL=test@localhost.com
TRAEFIK_CERTIFICATESRESOLVERS_LETSENCRYPT_STORAGE=/etc/panara-cloud/traefik/dynamic/acme.json
TRAEFIK_CERTIFICATESRESOLVERS_LETSENCRYPT_HTTP_CHALLENGE=true`;

/** One field, so a dialog: Traefik's environment, locked until unlocked so
    it isn't changed by a stray key. */
export const EditTraefikEnv = ({ children, serverId }: Props) => {
	const [locked, setLocked] = useState(true);
	const [isOpen, setIsOpen] = useState(false);
	const traefik = useHostSnapshot<{ env: string[] }>(serverId, "traefik", {
		enabled: isOpen,
	});
	const data = traefik.data ? traefik.data.env.join("\n") : undefined;
	const setTraefikEnv = useAction(api.infra.webServer.setTraefikEnv);
	const waitForJob = useWaitForJob();
	const [isPending, setIsPending] = useState(false);
	const [isHealthCheckExecuting, setIsHealthCheckExecuting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const busy = isPending || isHealthCheckExecuting;

	const form = useForm<Schema>({
		defaultValues: { env: data || "" },
		resolver: standardSchemaResolver(schema),
	});

	useEffect(() => {
		if (data && !form.formState.isDirty) form.reset({ env: data });
	}, [form, data]);

	const onSubmit = async (values: Schema) => {
		setError(null);
		setIsPending(true);
		try {
			const jobId = await setTraefikEnv({
				env: values.env,
				serverId: hostId(serverId),
			}).finally(() => setIsPending(false));
			setIsHealthCheckExecuting(true);
			await waitForJob(jobId).finally(() => setIsHealthCheckExecuting(false));
			toast.success("Traefik environment saved");
			form.reset(values);
			traefik.refresh().catch(() => {});
		} catch (caught) {
			const message = errorMessage(caught);
			setError(message);
			toast.error("Couldn't save the Traefik environment", {
				description: message,
			});
		}
	};

	// ⌘S saves while unlocked.
	useEffect(() => {
		if (!isOpen) return;
		const handleKeyDown = (event: KeyboardEvent) => {
			if (
				(event.ctrlKey || event.metaKey) &&
				event.code === "KeyS" &&
				!busy &&
				!locked
			) {
				event.preventDefault();
				form.handleSubmit(onSubmit)();
			}
		};
		document.addEventListener("keydown", handleKeyDown);
		return () => document.removeEventListener("keydown", handleKeyDown);
	});

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				if (!open) {
					setLocked(true);
					setError(null);
					form.reset({ env: data || "" });
				}
			}}
		>
			<DialogTrigger
				render={children as React.ReactElement}
				nativeButton={rendersNativeButton(children)}
			/>
			<DialogContent className="flex max-h-[90vh] flex-col sm:max-w-4xl">
				<DialogHeader>
					<DialogTitle>Traefik environment</DialogTitle>
					<DialogDescription>
						The environment variables Traefik runs with.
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
						<FieldBlock
							control={form.control}
							name="env"
							label="Environment variables"
							hint={
								locked
									? "Locked against stray edits. Unlock it to change it."
									: "One KEY=value per line. Saving waits for Traefik to answer again."
							}
							addon={
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => setLocked(!locked)}
								>
									{locked ? "Unlock" : "Lock"}
								</Button>
							}
						>
							{(field) => (
								<CodeEditor
									language="properties"
									wrapperClassName="h-[min(35rem,55vh)] font-mono"
									placeholder={PLACEHOLDER}
									value={field.value}
									onChange={field.onChange}
									onBlur={field.onBlur}
									disabled={locked}
								/>
							)}
						</FieldBlock>
						<FormSaveError
							error={error}
							label="Couldn't save the environment."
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
						isLoading={busy}
						form={FORM_ID}
						type="submit"
						disabledReason={
							locked
								? "Unlock the editor first"
								: form.formState.isDirty
									? undefined
									: "No changes"
						}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
