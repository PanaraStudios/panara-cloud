"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { PackageIcon } from "@/components/glyphs";
import { Form, FormControl } from "@/components/ui/form";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	FieldBlock,
	FieldRow,
	FormBar,
	FormBody,
	FormGroup,
	FormPageHeader,
	FormSkeleton,
	TestConnection,
	TextField,
	useFirstFieldFocus,
	useFormSave,
} from "@/components/ui-kit/form";
import { NotFoundState } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";
import {
	type RegistryFormValues,
	registryDefaults,
	registryFields,
	registrySchema,
	registryServerId,
	registryValues,
	SIGN_IN_FIELDS,
} from "@/lib/registry-form";
import { useRouter } from "@/lib/router";
import { hostId, waitForJob } from "../../servers/host-jobs";

const LIST = "/settings/registries";
const FORM_ID = "registry-form";

/** Settings › Registries › New or Edit registry. */
export function RegistryPage({ registryId }: { registryId?: string }) {
	const registry = useQuery(
		api.sources.registries.get,
		registryId ? { registryId: registryId as Id<"registries"> } : "skip",
	);
	const stored = useMemo(
		() => (registry ? registryValues(registry) : null),
		[registry],
	);
	return (
		<div className="flex w-full flex-col gap-6">
			<FormPageHeader
				backHref={LIST}
				backLabel="Registries"
				title={registryId ? "Edit registry" : "New registry"}
				description="A private image registry to pull from, and to push builds to."
			/>
			{registryId && registry === undefined ? (
				<FormSkeleton groups={2} />
			) : registryId && registry === null ? (
				<NotFoundState
					icon={PackageIcon}
					noun="registry"
					backHref={LIST}
					backLabel="Back to registries"
				/>
			) : (
				<RegistryFields registryId={registryId} stored={stored} />
			)}
		</div>
	);
}

function RegistryFields({
	registryId,
	stored,
}: {
	registryId?: string;
	stored: RegistryFormValues | null;
}) {
	const router = useRouter();
	const client = useConvex();
	const { active } = useOrganization();
	const creating = !registryId;
	const focusFirst = useFirstFieldFocus(creating);
	const form = useForm<RegistryFormValues>({
		defaultValues: stored ?? registryDefaults(),
		resolver: standardSchemaResolver(registrySchema(creating)),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// A live update of the saved registry is taken in only while nothing has
	// been edited here.
	const seen = useRef(stored);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const allServers = useQuery(api.servers.list, { organizationId: active.id });
	const serversOf = (type: "deploy" | "build") =>
		(allServers ?? []).filter(
			(server) => server.serverType === type && server.sshKeyId,
		);
	const deployServers = serversOf("deploy");
	const buildServers = serversOf("build");
	const serverId = useWatch({ control: form.control, name: "serverId" });
	const selectedServer = [...deployServers, ...buildServers].find(
		(server) => server._id === serverId,
	);

	// A test is a `docker login` job on the chosen host; the agent records
	// the outcome on the test row before the job finishes.
	const awaitTest = async (started: {
		testId: Id<"registryTests">;
		jobId: Id<"jobs">;
	}) => {
		const job = await waitForJob(client, started.jobId);
		const test = await client.query(api.sources.registries.getTest, {
			testId: started.testId,
		});
		if (test?.status === "succeeded") return true;
		throw new Error(test?.error ?? job.error ?? "Registry Test Failed");
	};
	const startDraftTest = useAction(api.sources.registries.test);
	const startTestById = useMutation(api.sources.registries.testById);
	const createRegistry = useAction(api.sources.registries.create);
	const updateRegistry = useAction(api.sources.registries.update);

	const save = useFormSave<RegistryFormValues>({
		save: async (values) => {
			const fields = registryFields(values);
			const started = registryId
				? await updateRegistry({
						registryId: registryId as Id<"registries">,
						...fields,
						serverId: hostId(fields.serverId),
					})
				: await createRegistry({
						organizationId: active.id,
						...fields,
						password: fields.password ?? "",
						serverId: hostId(fields.serverId),
					});
			// Saving also logs the host in; report a failed login once known.
			awaitTest(started).catch((err) => {
				toast.error("Registry login failed", {
					description: errorMessage(err),
				});
			});
		},
		success: creating ? "Registry added" : "Registry saved",
		failure: creating
			? "Couldn't add the registry"
			: "Couldn't save the registry",
		onSaved: () => router.push(LIST),
	});

	const tested = useWatch({
		control: form.control,
		name: [...SIGN_IN_FIELDS, "serverId"],
	});
	// Editing with the password left empty tests the saved credentials.
	const signIn = async () => {
		const values = form.getValues();
		const host = values.registryUrl.trim() || "Docker Hub";
		if (registryId && !values.password) {
			await awaitTest(
				await startTestById({
					registryId: registryId as Id<"registries">,
					serverId: hostId(registryServerId(values.serverId)),
				}),
			);
			return `Signed in to ${host}`;
		}
		const ok = await form.trigger([...SIGN_IN_FIELDS], { shouldFocus: true });
		if (!ok) return null;
		if (!values.password) {
			form.setError(
				"password",
				{ type: "manual", message: "Enter the password or token" },
				{ shouldFocus: true },
			);
			return null;
		}
		await awaitTest(
			await startDraftTest({
				organizationId: active.id,
				registryUrl: values.registryUrl || "",
				username: values.username,
				password: values.password,
				serverId: hostId(registryServerId(values.serverId)),
			}),
		);
		return `Signed in to ${host}`;
	};

	return (
		<Form {...form}>
			<form
				id={FORM_ID}
				method="post"
				noValidate
				onSubmit={form.handleSubmit(save.submit)}
			>
				<FormBody>
					<FormGroup
						title="Registry"
						description="Its name in Panara Cloud and where it is."
					>
						<TextField
							control={form.control}
							name="registryName"
							label="Name"
							placeholder="GitHub Container Registry"
							autoFocus={focusFirst}
						/>
						<FieldRow>
							<TextField
								control={form.control}
								name="registryUrl"
								label="Registry host"
								optional
								placeholder="Docker Hub"
								mono
								hint="The hostname only, such as ghcr.io. Empty means Docker Hub."
							/>
							<TextField
								control={form.control}
								name="imagePrefix"
								label="Image prefix"
								optional
								placeholder="my-org"
								mono
								hint="Builds pushed here go under it, such as my-org/app."
							/>
						</FieldRow>
					</FormGroup>

					<FormGroup
						title="Sign in"
						description="The account Docker signs in with, and the server it signs in on."
					>
						<FieldRow>
							<TextField
								control={form.control}
								name="username"
								label="Username"
								autoComplete="username"
							/>
							<TextField
								control={form.control}
								name="password"
								label="Password or token"
								type="password"
								autoComplete="one-time-code"
								placeholder={creating ? "" : "Saved"}
								hint={
									creating
										? "Stored encrypted; it is never shown again."
										: "Leave it empty to keep the saved password."
								}
							/>
						</FieldRow>
						<FieldBlock
							control={form.control}
							name="serverId"
							label="Server"
							optional
							wrapControl={false}
							hint={
								selectedServer
									? `Signs in on ${selectedServer.name}, and the registry is available on that server.`
									: "Where to sign in to the registry. Empty means the panel host."
							}
						>
							{(field, state) => (
								<Select
									names="server"
									value={field.value || null}
									onValueChange={(value) => field.onChange(value ?? "")}
								>
									<FormControl>
										<SelectTrigger
											ref={field.ref}
											onBlur={field.onBlur}
											aria-invalid={!!state.error}
											className="w-full"
										>
											<SelectValue placeholder="Panel host" />
										</SelectTrigger>
									</FormControl>
									<SelectContent>
										{deployServers.length > 0 ? (
											<SelectGroup>
												<SelectLabel>Deploy servers</SelectLabel>
												{deployServers.map((server) => (
													<SelectItem key={server._id} value={server._id}>
														{server.name}
													</SelectItem>
												))}
											</SelectGroup>
										) : null}
										{buildServers.length > 0 ? (
											<SelectGroup>
												<SelectLabel>Build servers</SelectLabel>
												{buildServers.map((server) => (
													<SelectItem key={server._id} value={server._id}>
														{server.name}
													</SelectItem>
												))}
											</SelectGroup>
										) : null}
										<SelectGroup>
											<SelectItem value="none">None</SelectItem>
										</SelectGroup>
									</SelectContent>
								</Select>
							)}
						</FieldBlock>
						<TestConnection run={signIn} values={tested} />
					</FormGroup>
				</FormBody>
				<FormBar
					form={form}
					formId={FORM_ID}
					creating={creating}
					submitLabel={creating ? "Add registry" : "Save"}
					cancelHref={LIST}
					saving={save.saving}
					error={save.error}
				/>
			</form>
		</Form>
	);
}
