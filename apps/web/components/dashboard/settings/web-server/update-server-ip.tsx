"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { RefreshIcon } from "@/components/glyphs";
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
import { FormSaveError, TextField } from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { rendersNativeButton } from "@/lib/native-button";
import { usePanelPublicIp } from "./panel-actions";

const schema = z.object({
	serverIp: z.string(),
});

type Schema = z.infer<typeof schema>;

interface Props {
	children?: React.ReactNode;
	serverId?: string;
}

const FORM_ID = "update-server-ip-form";

/** One field, so a dialog: the panel host's public address. */
export const UpdateServerIp = ({ children }: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	const data = useQuery(api.infra.webServer.get);
	const ip = usePanelPublicIp(isOpen);
	const updateServerIp = useMutation(api.infra.webServer.updateServerIp);
	const [isPending, setIsPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const form = useForm<Schema>({
		defaultValues: { serverIp: data?.serverIp || "" },
		resolver: standardSchemaResolver(schema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	useEffect(() => {
		if (data && !form.formState.isDirty) {
			form.reset({ serverIp: data.serverIp || "" });
		}
	}, [form, data]);

	const onSubmit = async (values: Schema) => {
		setIsPending(true);
		setError(null);
		await updateServerIp({ serverIp: values.serverIp })
			.then(() => {
				toast.success("Server IP saved");
				form.reset(values);
				setIsOpen(false);
			})
			.catch((caught) => {
				const message = errorMessage(caught);
				setError(message);
				toast.error("Couldn't save the server IP", { description: message });
			})
			.finally(() => setIsPending(false));
	};

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				setIsOpen(open);
				if (!open) {
					form.reset({ serverIp: data?.serverIp || "" });
					setError(null);
				}
			}}
		>
			<DialogTrigger
				render={children as React.ReactElement}
				nativeButton={rendersNativeButton(children)}
			/>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Server IP</DialogTitle>
					<DialogDescription>
						The public address of the panel host, used for generated domains.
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
						<TextField
							control={form.control}
							name="serverIp"
							label="Server IP"
							mono
							placeholder="203.0.113.10"
							hint={
								ip
									? `The panel host answers on ${ip}. The button beside the field fills it in.`
									: "Looking up the panel host's public IP…"
							}
							addon={(field) => (
								<Button
									type="button"
									variant="outline"
									size="icon-lg"
									aria-label="Use the current public IP"
									title="Use the current public IP"
									onClick={() =>
										ip &&
										form.setValue("serverIp", ip, {
											shouldDirty: true,
											shouldValidate: form.formState.submitCount > 0,
										})
									}
									disabled={!ip || field.value === ip}
								>
									<RefreshIcon />
								</Button>
							)}
						/>
						<FormSaveError error={error} label="Couldn't save the IP." />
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
