"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { type Control, useFieldArray, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import {
	FormNote,
	FormSection,
} from "@/components/dashboard/application/form-kit";
import { SelectorIcon } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Command,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Form, FormControl } from "@/components/ui/form";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import {
	FieldBlock,
	FormBody,
	FormGroup,
	SectionActions,
	SwitchField,
} from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { cn } from "@/lib/utils";
import { asNetworkId, useNetworks } from "./use-networks";

interface Props {
	composeId: string;
}

const serviceSchema = z.object({
	serviceName: z.string(),
	networkIds: z.array(z.string()),
	detachPanaraCloudNetwork: z.boolean(),
});

const formSchema = z.object({
	services: z.array(serviceSchema),
});

type FormValues = z.infer<typeof formSchema>;

export const AssignComposeNetworks = ({ composeId }: Props) => {
	const id = composeId as Id<"compose">;
	const compose = useQuery(api.compose.crud.get, { composeId: id });
	const loadServices = useMutation(api.compose.deploy.loadServices);
	const update = useMutation(api.compose.crud.update);
	const [isPending, setIsPending] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	// The service names live on the compose row (`services`); loading them
	// runs an agent op whose failure lands on the op.
	const [opId, setOpId] = useState<Id<"composeOps"> | null>(null);
	const op = useQuery(api.compose.deploy.getOp, opId ? { opId } : "skip");
	const isRefetchingServices = !!opId && !op?.completedAt && !op?.error;
	const servicesError = op?.error ?? null;
	const services = compose?.services;
	const isLoadingServices =
		compose === undefined || (services === undefined && isRefetchingServices);

	const runLoad = async (fetch: boolean) => {
		try {
			const started = await loadServices({ composeId: id, fetch });
			setOpId(started.opId);
		} catch (error) {
			toast.error("Error loading services", {
				description: errorMessage(error),
			});
		}
	};

	// Read the services from the host's copy first ("cache").
	const loaded = compose !== undefined;
	const hasServices = services !== undefined;
	useEffect(() => {
		if (loaded && !hasServices) void runLoad(false);
	}, [loaded, hasServices]);

	const onRetry = () => void runLoad(true);

	const networks = useNetworks(compose?.serverId);

	const form = useForm<FormValues>({
		resolver: standardSchemaResolver(formSchema),
		defaultValues: { services: [] },
	});
	const { fields } = useFieldArray({
		control: form.control,
		name: "services",
	});

	useEffect(() => {
		if (!services) return;
		const serviceNetworks = compose?.serviceNetworks ?? [];
		form.reset({
			services: services.map((serviceName) => {
				const config = serviceNetworks.find(
					(s) => s.serviceName === serviceName,
				);
				return {
					serviceName,
					networkIds: (config?.networkIds as string[] | undefined) ?? [],
					detachPanaraCloudNetwork: config?.detachPanaraCloudNetwork ?? false,
				};
			}),
		});
	}, [services, compose?.serviceNetworks, form]);

	const allowsBridge = compose?.composeType === "docker-compose";
	const availableNetworks = (networks ?? []).filter(
		(n) => allowsBridge || n.driver === "overlay",
	);

	const onSubmit = async (values: FormValues) => {
		setIsPending(true);
		try {
			const serviceNetworks = values.services
				.filter((s) => s.networkIds.length > 0 || s.detachPanaraCloudNetwork)
				.map((s) => ({
					serviceName: s.serviceName,
					networkIds: s.networkIds.map(asNetworkId),
					detachPanaraCloudNetwork: s.detachPanaraCloudNetwork,
				}));
			await update({
				composeId: id,
				serviceNetworks,
			});
			toast.success("Networks saved", {
				description: "Redeploy the stack to apply them.",
			});
			setSaveError(null);
		} catch (error) {
			const message = errorMessage(error);
			setSaveError(message);
			toast.error("Couldn't save the networks", { description: message });
		} finally {
			setIsPending(false);
		}
	};

	return (
		<FormSection
			title="Networks"
			description="Attach Docker networks per service and detach it from panara-cloud-network. Takes effect on the next deploy."
			actions={
				<Button
					variant="outline"
					size="sm"
					className="max-sm:min-h-9"
					isLoading={isRefetchingServices}
					onClick={onRetry}
				>
					Refresh
				</Button>
			}
		>
			{servicesError ? (
				<div className="flex flex-wrap items-center justify-between gap-3">
					<p className="max-w-2xl text-muted-foreground text-sm">
						Couldn't load the compose services. If this compose was just created
						from a template it hasn't been cloned yet: reload to clone the
						repository and read its services.
					</p>
					<Button
						variant="outline"
						size="sm"
						className="max-sm:min-h-9"
						isLoading={isRefetchingServices}
						onClick={onRetry}
					>
						Reload services
					</Button>
				</div>
			) : isLoadingServices ? (
				<FormNote>Loading services…</FormNote>
			) : !services?.length ? (
				<FormNote>No services found in this compose.</FormNote>
			) : (
				<Form {...form}>
					<form
						method="post"
						noValidate
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex min-w-0 flex-col gap-2 max-sm:[&_[role=switch]]:after:-inset-y-2.5"
					>
						<FormBody>
							{fields.map((fieldItem, index) => (
								<FormGroup
									key={fieldItem.id}
									title={
										<span className="font-mono text-[13px] max-xl:wrap-anywhere">
											{fieldItem.serviceName}
										</span>
									}
								>
									<NetworksField
										control={form.control}
										name={`services.${index}.networkIds`}
										availableNetworks={availableNetworks}
										allowsBridge={allowsBridge}
									/>
									<SwitchField
										control={form.control}
										name={`services.${index}.detachPanaraCloudNetwork`}
										label="Detach panara-cloud-network"
										hint="The service leaves the shared network, so other services reach it only through the networks above."
									/>
								</FormGroup>
							))}
						</FormBody>
						<SectionActions error={saveError}>
							<Button
								type="submit"
								className="max-sm:min-h-9"
								disabledReason={
									form.formState.isDirty ? undefined : "No changes"
								}
								isLoading={isPending}
							>
								Save
							</Button>
						</SectionActions>
					</form>
				</Form>
			)}
		</FormSection>
	);
};

type NetworkOption = { networkId: string; name: string; driver: string };

/** The networks one service joins: a searchable list with a check per
    network, and the chosen ones under it. */
function NetworksField({
	control,
	name,
	availableNetworks,
	allowsBridge,
}: {
	control: Control<FormValues>;
	name: `services.${number}.networkIds`;
	availableNetworks: NetworkOption[];
	allowsBridge: boolean;
}) {
	const [open, setOpen] = useState(false);
	return (
		<FieldBlock
			control={control}
			name={name}
			label="Networks"
			optional
			wrapControl={false}
			hint={
				allowsBridge
					? "Networks on this stack's server."
					: "Overlay networks on this stack's server: a Swarm stack can't join a bridge network."
			}
		>
			{(field) => {
				const value = field.value as string[];
				const selected = availableNetworks.filter((n) =>
					value.includes(n.networkId),
				);
				const toggle = (networkId: string) => {
					field.onChange(
						value.includes(networkId)
							? value.filter((id) => id !== networkId)
							: [...value, networkId],
					);
				};
				return (
					<div className="flex min-w-0 flex-col gap-2">
						<Popover open={open} onOpenChange={setOpen}>
							<FormControl>
								<PopoverTrigger
									render={
										<Button
											type="button"
											variant="outline"
											autoIcon={false}
											aria-expanded={open}
											className="h-control w-full justify-between font-normal"
										/>
									}
								>
									<span
										className={cn(
											"truncate",
											selected.length === 0 && "text-muted-foreground",
										)}
									>
										{selected.length > 0
											? `${selected.length} ${selected.length === 1 ? "network" : "networks"} chosen`
											: "None"}
									</span>
									<SelectorIcon className="size-4 shrink-0 opacity-50" />
								</PopoverTrigger>
							</FormControl>
							<PopoverContent
								className="w-[var(--anchor-width)] p-0"
								align="start"
							>
								<Command>
									<CommandInput placeholder="Search networks" className="h-9" />
									<CommandList className="max-h-60">
										{availableNetworks.length === 0 ? (
											<div className="py-6 text-center text-muted-foreground text-sm">
												No networks on this server yet.
											</div>
										) : (
											<CommandGroup>
												{availableNetworks.map((n) => {
													const isSelected = value.includes(n.networkId);
													return (
														<CommandItem
															key={n.networkId}
															value={n.name}
															onSelect={() => toggle(n.networkId)}
															className="cursor-pointer max-sm:min-h-9"
														>
															<Checkbox
																checked={isSelected}
																className="mr-2 max-sm:after:-inset-y-2.5"
																onCheckedChange={() => toggle(n.networkId)}
															/>
															<span className="max-xl:min-w-0 max-xl:wrap-anywhere">
																{n.name}
															</span>
															<Badge
																variant="outline"
																className="ml-2 max-xl:shrink-0"
															>
																{n.driver}
															</Badge>
														</CommandItem>
													);
												})}
											</CommandGroup>
										)}
									</CommandList>
								</Command>
							</PopoverContent>
						</Popover>
						{selected.length > 0 ? (
							<div className="flex flex-wrap gap-1.5">
								{selected.map((n) => (
									<Badge
										key={n.networkId}
										variant="secondary"
										className="max-xl:max-w-full"
									>
										<span className="max-xl:truncate" title={n.name}>
											{n.name}
										</span>
									</Badge>
								))}
							</div>
						) : null}
					</div>
				);
			}}
		</FieldBlock>
	);
}
