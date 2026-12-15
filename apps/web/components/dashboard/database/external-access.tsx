"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import {
	databaseId,
	useDatabase,
} from "@/components/dashboard/database/use-database";
import { usePendingMutation } from "@/components/dashboard/shared/use-pending-mutation";
import { ToggleVisibilityInput } from "@/components/shared/toggle-visibility-input";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { Label } from "@/components/ui/label";
import {
	FieldRow,
	SectionActions,
	TextField,
	useFormSave,
} from "@/components/ui-kit/form";
import {
	DEFAULT_PORT,
	type ExternalAccessKind,
	type ExternalAccessValues,
	externalAccessInput,
	externalAccessSchema,
	externalAccessValues,
	externalConnectionUrl,
} from "@/lib/external-access-form";
import Link from "@/lib/router/link";
import { FormSection } from "../application/form-kit";

/** A read-only URL with its password hidden until asked for. */
function ConnectionUrl({
	id,
	label,
	value,
}: {
	id: string;
	label: string;
	value: string;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<Label htmlFor={id}>{label}</Label>
			<ToggleVisibilityInput id={id} value={value} disabled />
		</div>
	);
}

/** A database's public ports: one for most engines, three for libsql.
    The connection URLs follow the saved ports. */
export function ExternalAccess({
	kind,
	id,
}: {
	kind: ExternalAccessKind;
	id: string;
}) {
	const data = useDatabase(id);
	const { mutateAsync } = usePendingMutation(
		api.databases.databases.saveExternalPort,
	);
	const stored = useMemo(
		() => (data ? externalAccessValues(data) : null),
		[data],
	);
	const form = useForm<ExternalAccessValues>({
		defaultValues: stored ?? externalAccessValues({}),
		resolver: standardSchemaResolver(externalAccessSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// The saved ports replace the values only while nothing is typed.
	const seen = useRef<ExternalAccessValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const libsql = kind === "libsql";
	const save = useFormSave<ExternalAccessValues>({
		save: async (values) => {
			await mutateAsync({
				databaseId: databaseId(id),
				...externalAccessInput(kind, values),
			});
			form.reset(values);
		},
		success: libsql ? "External port/ports updated" : "External port updated",
		failure: "Couldn't save the external port",
	});

	const connection = data ?? {};
	const showGrpc = libsql && data?.sqldNode !== "replica";

	return (
		<FormSection
			title="Public access"
			description="Set a port to reach this database from the internet. Nothing else on the server may use it."
		>
			{data && !data.serverIp ? (
				<p className="flex gap-2 text-muted-foreground text-sm">
					<span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-warning" />
					<span>
						{data.serverId ? "This server" : "The Panara Cloud host"} has no IP
						address yet, so the connection URL is incomplete.{" "}
						<Link
							href="/settings/server"
							className="font-medium text-foreground hover:underline"
						>
							Set the server IP
						</Link>
					</span>
				</p>
			) : null}
			<Form {...form}>
				<form
					method="post"
					noValidate
					onSubmit={form.handleSubmit(save.submit)}
					className="flex flex-col gap-5"
				>
					<TextField
						control={form.control}
						name="externalPort"
						label="External port"
						optional
						inputMode="numeric"
						placeholder={DEFAULT_PORT[kind]}
						hint="Empty keeps the database off the internet."
					/>
					{data?.externalPort ? (
						<ConnectionUrl
							id={`${kind}-external-connection-url`}
							label="External connection URL"
							value={externalConnectionUrl(kind, connection, data.externalPort)}
						/>
					) : null}
					{libsql ? (
						<FieldRow>
							<TextField
								control={form.control}
								name="externalAdminPort"
								label="External admin port"
								optional
								inputMode="numeric"
								placeholder="5000"
							/>
							{showGrpc ? (
								<TextField
									control={form.control}
									name="externalGRPCPort"
									label="External gRPC port"
									optional
									inputMode="numeric"
									placeholder="5001"
								/>
							) : null}
						</FieldRow>
					) : null}
					{showGrpc && data?.externalGRPCPort ? (
						<ConnectionUrl
							id="libsql-external-grpc-url"
							label="External gRPC URL"
							value={externalConnectionUrl(
								kind,
								connection,
								data.externalGRPCPort,
							)}
						/>
					) : null}
					<SectionActions error={save.error}>
						<Button
							type="submit"
							isLoading={save.saving}
							disabledReason={form.formState.isDirty ? undefined : "No changes"}
						>
							Save
						</Button>
					</SectionActions>
				</form>
			</Form>
		</FormSection>
	);
}
