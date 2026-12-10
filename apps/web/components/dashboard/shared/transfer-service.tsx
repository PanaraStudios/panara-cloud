"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation } from "convex/react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { TransferIcon } from "@/components/glyphs";
import { useServerNames } from "@/components/servers/use-server-states";
import { AlertBlock } from "@/components/shared/alert-block";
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
} from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { useRouter } from "@/lib/router";
import { type JobId, useJobStatus } from "./job-logs";

const LOCAL_SERVER = "panara-cloud";

const transferSchema = z.object({
	targetServerId: z.string().min(1, "Choose the server to move it to"),
	removeSourceData: z.boolean(),
});

type TransferForm = z.infer<typeof transferSchema>;

export type ServiceType =
	| "application"
	| "compose"
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql";

interface Props {
	id: string;
	type: ServiceType;
	serverId?: string | null;
	/** Text trigger instead of the icon button (settings pages). */
	label?: string;
	/** Why a transfer can't start right now (`lib/service-actions`). */
	disabledReason?: string | null;
}

export const TransferService = ({
	id,
	type,
	serverId,
	label,
	disabledReason,
}: Props) => {
	const servers = useServerNames();
	const transferApplication = useMutation(api.applications.transfer.start);
	const transferCompose = useMutation(api.compose.transfer.start);
	const transferDatabase = useMutation(api.databases.transfer.start);
	const [isOpen, setIsOpen] = useState(false);
	const router = useRouter();
	const [isTransferring, setIsTransferring] = useState(false);
	const [jobId, setJobId] = useState<JobId | null>(null);
	const { job } = useJobStatus(jobId);

	// Servers the panel can reach to deploy on.
	const targets = [
		...(serverId
			? [{ serverId: LOCAL_SERVER, name: "Panara Cloud Server" }]
			: []),
		...(servers ?? [])
			.filter(
				(server) =>
					server.state !== "notSetUp" &&
					server.serverType === "deploy" &&
					server._id !== serverId,
			)
			.map((server) => ({ serverId: server._id as string, name: server.name })),
	];

	const [error, setError] = useState<string | null>(null);
	const form = useForm<TransferForm>({
		defaultValues: { targetServerId: "", removeSourceData: false },
		resolver: standardSchemaResolver(transferSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	useEffect(() => {
		if (!isTransferring || !job) return;
		if (job.status === "succeeded") {
			setIsTransferring(false);
			toast.success("Service transferred successfully");
		} else if (job.status === "failed" || job.status === "cancelled") {
			setIsTransferring(false);
			toast.error("Transfer failed, check the logs");
		}
	}, [isTransferring, job]);

	const startTransfer = (request: {
		targetServerId: Id<"servers"> | undefined;
		removeSourceData: boolean;
	}) => {
		switch (type) {
			case "application":
				return transferApplication({
					applicationId: id as Id<"applications">,
					...request,
				});
			case "compose":
				return transferCompose({ composeId: id as Id<"compose">, ...request });
			default:
				return transferDatabase({
					databaseId: id as Id<"databases">,
					...request,
				});
		}
	};

	const onSubmit = async (values: TransferForm) => {
		setIsTransferring(true);
		setError(null);
		try {
			const started = await startTransfer({
				targetServerId:
					values.targetServerId === LOCAL_SERVER
						? undefined
						: (values.targetServerId as Id<"servers">),
				removeSourceData: values.removeSourceData,
			});
			setJobId(started);
			setIsOpen(false);
			router.push(`/activity/jobs/${started}`);
		} catch (caught) {
			setIsTransferring(false);
			const message = errorMessage(caught);
			setError(message);
			toast.error("Couldn't start the transfer", { description: message });
		}
	};

	return (
		<>
			<Dialog
				open={isOpen}
				onOpenChange={(open) => {
					setIsOpen(open);
					if (!open) {
						form.reset();
						setError(null);
					}
				}}
			>
				<DialogTrigger
					disabled={Boolean(disabledReason)}
					render={
						label ? (
							<Button
								variant="outline"
								isLoading={isTransferring}
								disabledReason={disabledReason}
							/>
						) : (
							<Button
								variant="ghost"
								size="icon"
								className="group"
								isLoading={isTransferring}
								disabledReason={disabledReason}
							/>
						)
					}
				>
					{label ?? (
						<TransferIcon className="size-4 text-muted-foreground group-hover:text-foreground" />
					)}
				</DialogTrigger>
				<DialogContent className="flex max-h-[90vh] flex-col overflow-y-auto overscroll-contain sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>Transfer to another server</DialogTitle>
						<DialogDescription>
							Moves this service with its volumes, bind mounts, file mounts and
							configuration to the selected server, then deploys it there.
						</DialogDescription>
					</DialogHeader>
					{targets.length === 0 ? (
						<AlertBlock type="info">
							There are no other servers available to transfer this service to.
						</AlertBlock>
					) : (
						<Form {...form}>
							<form
								method="post"
								noValidate
								onSubmit={form.handleSubmit(onSubmit)}
								id="hook-form-transfer-service"
								className="flex flex-col gap-5"
							>
								<SelectField
									control={form.control}
									name="targetServerId"
									label="Target server"
									names="server"
									placeholder="Choose a server"
									options={targets.map((server) => ({
										value: server.serverId,
										label: server.name,
									}))}
								/>
								<SwitchField
									control={form.control}
									name="removeSourceData"
									label="Remove volumes from the source server"
									hint="Once the transfer has finished."
								/>
								<AlertBlock type="warning">
									<ul className="list-disc pl-4 space-y-1">
										<li>The service is stopped while its data is copied.</li>
										<li>
											Point your DNS records to the new server, certificates are
											issued again there.
										</li>
										<li>
											Networks that only exist on the current server are
											detached.
										</li>
										<li>
											Bind mount host paths are copied but never deleted from
											the source server.
										</li>
									</ul>
								</AlertBlock>
								<FormSaveError
									error={error}
									label="Couldn't start the transfer."
								/>
							</form>
						</Form>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setIsOpen(false)}
						>
							Cancel
						</Button>
						{targets.length > 0 && (
							<Button
								isLoading={isTransferring}
								form="hook-form-transfer-service"
								type="submit"
							>
								Transfer
							</Button>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};
