"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation } from "convex/react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { ClockIcon } from "@/components/glyphs";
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
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	sandboxTimeoutMinutes,
	sandboxTimeoutMs,
	sandboxTimeoutSchema,
} from "@/lib/sandbox-form";

type Values = z.infer<typeof sandboxTimeoutSchema>;

interface Props {
	sandboxId: string;
	currentTimeoutMs: number;
}

const FORM_ID = "extend-sandbox-form";

/** One field, so a dialog: how long the sandbox may sit idle. Saving
    restarts the countdown, so it stays available without changes. */
export const ExtendSandboxTimeout = ({
	sandboxId,
	currentTimeoutMs,
}: Props) => {
	const [open, setOpen] = useState(false);
	const updateTimeout = useMutation(api.live.sandboxes.updateTimeout);
	const current = { minutes: sandboxTimeoutMinutes(currentTimeoutMs) };
	const form = useForm<Values>({
		defaultValues: current,
		resolver: standardSchemaResolver(sandboxTimeoutSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	const save = useFormSave<Values>({
		save: async (values) => {
			await updateTimeout({
				sandboxId: sandboxId as Id<"sandboxes">,
				timeoutMs: sandboxTimeoutMs(values.minutes),
			});
			form.reset(values);
		},
		success: "Timeout updated",
		failure: "Couldn't update the timeout",
		onSaved: () => setOpen(false),
	});

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) form.reset(current);
			}}
		>
			<DialogTrigger render={<Button variant="outline" />}>
				<ClockIcon data-icon="inline-start" />
				Idle timeout…
			</DialogTrigger>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Idle timeout</DialogTitle>
					<DialogDescription>
						The sandbox is removed this many minutes after its last activity.
						Saving also restarts the countdown, even with the same value.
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
						<TextField
							control={form.control}
							name="minutes"
							label="Idle timeout (minutes)"
							inputMode="decimal"
							placeholder="5"
							hint="From 1 to 1440 minutes (24 hours)."
						/>
						<FormSaveError
							error={save.error}
							label="Couldn't update the timeout."
						/>
					</form>
				</Form>
				<DialogFooter>
					<Button type="button" variant="ghost" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					<Button type="submit" form={FORM_ID} isLoading={save.saving}>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
