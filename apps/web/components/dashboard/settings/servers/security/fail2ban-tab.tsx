"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { BlockedIcon, ClockIcon } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
	ChoiceField,
	FieldBlock,
	FieldRow,
	SectionActions,
	TextField,
} from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import {
	type Fail2banConfig,
	type Fail2banFormValues,
	fail2banConfig,
	fail2banSchema,
	fail2banValues,
} from "@/lib/fail2ban-form";
import { BannedIps } from "./banned-ips";
import { ErrorState, LoadingState, SectionHeader } from "./section-header";
import { useSecurityAction, useSecurityQuery } from "./use-security";

const BAN_KINDS = [
	{ value: "temporary", label: "Temporary", icon: ClockIcon },
	{ value: "permanent", label: "Permanent", icon: BlockedIcon },
] as const;

type Fail2banStatus = {
	installed: boolean;
	active: boolean;
	managedByPanaraCloud: boolean;
	config: Fail2banConfig;
	jails: {
		name: string;
		currentlyFailed: number;
		currentlyBanned: number;
		totalBanned: number;
	}[];
	bans: {
		ip: string;
		jail: string;
		bannedAt: string | null;
		expiresAt: string | null;
		permanent: boolean;
	}[];
	panelIps: string[];
};

interface Props {
	serverId: string;
	canEdit: boolean;
}

export const Fail2banTab = ({ serverId, canEdit }: Props) => {
	const { data, isPending, isError, error, refetch, isRefetching } =
		useSecurityQuery<Fail2banStatus>(serverId, "fail2ban");
	const configure = useSecurityAction();
	const setEnabled = useSecurityAction();

	const [saveError, setSaveError] = useState<string | null>(null);
	const stored = useMemo(
		() => (data ? fail2banValues(data.config, data.panelIps ?? []) : null),
		[data],
	);
	const form = useForm<Fail2banFormValues>({
		resolver: standardSchemaResolver(fail2banSchema),
		defaultValues: stored ?? fail2banValues(undefined),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	// What the server reports replaces the values only while nothing is typed.
	const seen = useRef<Fail2banFormValues | null>(null);
	useEffect(() => {
		if (!stored || seen.current === stored) return;
		seen.current = stored;
		if (!form.formState.isDirty) form.reset(stored);
	}, [stored, form]);

	const onSubmit = async (values: Fail2banFormValues) => {
		setSaveError(null);
		try {
			await configure.mutateAsync(serverId, {
				type: "configureFail2ban",
				config: fail2banConfig(values),
			});
			toast.success(
				data?.installed ? "Fail2ban updated" : "Fail2ban installed and enabled",
			);
			form.reset(values);
			await refetch();
		} catch (err) {
			const message = errorMessage(err) || "Error configuring Fail2ban";
			setSaveError(message);
			toast.error("Couldn't save Fail2ban", { description: message });
		}
	};

	const permanentBan = useWatch({
		control: form.control,
		name: "permanentBan",
	});
	const panelIps = data?.panelIps ?? [];

	if (isPending) return <LoadingState label="Checking Fail2ban status..." />;
	if (isError)
		return (
			<ErrorState
				message={error.message}
				onRetry={() => refetch()}
				isRetrying={isRefetching}
			/>
		);

	return (
		<div className="flex flex-col gap-4">
			<SectionHeader
				icon={BlockedIcon}
				title="Fail2ban"
				description="Bans IPs that repeatedly fail to authenticate over SSH."
				onRefresh={() => refetch()}
				isRefreshing={isRefetching}
			/>
			<div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
				<div className="flex items-center gap-2 text-sm">
					<span className="text-muted-foreground">Installed</span>
					<Badge variant={data.installed ? "success" : "destructive"}>
						{data.installed ? "Yes" : "No"}
					</Badge>
				</div>
				<div className="flex items-center gap-2 text-sm">
					<span className="text-muted-foreground">Service</span>
					<Badge variant={data.active ? "success" : "destructive"}>
						{data.active ? "Active" : "Inactive"}
					</Badge>
				</div>
				{data.installed && !data.managedByPanaraCloud && (
					<Badge variant="warning">Not configured by Panara Cloud</Badge>
				)}
				{data.installed && (
					<div className="ml-auto flex items-center gap-2">
						<Label htmlFor="fail2ban-enabled">Enabled</Label>
						<Switch
							id="fail2ban-enabled"
							checked={data.active}
							disabled={!canEdit || setEnabled.isPending}
							onCheckedChange={async (enabled) => {
								try {
									await setEnabled.mutateAsync(serverId, {
										type: "setFail2banEnabled",
										enabled,
									});
									toast.success(
										enabled ? "Fail2ban enabled" : "Fail2ban disabled",
									);
									await refetch();
								} catch (err) {
									toast.error(errorMessage(err));
								}
							}}
						/>
					</div>
				)}
			</div>
			<Form {...form}>
				<form
					method="post"
					noValidate
					onSubmit={form.handleSubmit(onSubmit)}
					className="flex flex-col gap-5"
				>
					<fieldset disabled={!canEdit} className="contents">
						<FieldRow>
							<TextField
								control={form.control}
								name="maxretry"
								label="Max retries"
								inputMode="numeric"
								placeholder="5"
								hint="Failures before an address is banned."
							/>
							<TextField
								control={form.control}
								name="findtimeMinutes"
								label="Find time (minutes)"
								inputMode="numeric"
								placeholder="10"
								hint="The window failures are counted in."
							/>
						</FieldRow>
						<ChoiceField
							control={form.control}
							name="permanentBan"
							label="Ban duration"
							options={BAN_KINDS}
							hint={(value) =>
								value === "permanent"
									? "Banned IPs stay blocked until you unban them."
									: "Banned IPs are let in again after the ban time."
							}
						/>
						{permanentBan === "temporary" ? (
							<TextField
								control={form.control}
								name="bantimeMinutes"
								label="Ban time (minutes)"
								inputMode="numeric"
								placeholder="60"
							/>
						) : null}
						<FieldBlock
							control={form.control}
							name="ignoreip"
							label="Never banned"
							optional
							hint={`One IP or CIDR range per line.${
								panelIps.length > 0
									? ` The Panara Cloud panel (${panelIps.join(", ")}) is always allowed.`
									: ""
							}`}
						>
							{(field) => (
								<Textarea
									{...field}
									spellCheck={false}
									placeholder={"203.0.113.10\n198.51.100.0/24"}
									className="min-h-20 font-mono text-[13px] md:text-[13px]"
									rows={3}
								/>
							)}
						</FieldBlock>
					</fieldset>
					{canEdit ? null : (
						<p className="text-muted-foreground text-sm">
							Your role can view these settings but not change them.
						</p>
					)}
					<SectionActions
						error={saveError}
						failureLabel="Couldn't save Fail2ban."
					>
						<Button
							size="sm"
							type="submit"
							isLoading={configure.isPending}
							disabledReason={
								canEdit ? undefined : "Your role can't change this"
							}
						>
							{data.installed ? "Save configuration" : "Install and enable"}
						</Button>
					</SectionActions>
				</form>
			</Form>
			{data.active && (
				<>
					<BannedIps
						serverId={serverId}
						bans={data.bans ?? []}
						panelIps={data.panelIps ?? []}
						canBanManually={(data.jails ?? []).some(
							(jail) => jail.name === "panara-cloud-manual",
						)}
						canEdit={canEdit}
						onChange={refetch}
					/>
					<div className="overflow-hidden rounded-xl border border-border bg-card">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Jail</TableHead>
									<TableHead>Failing</TableHead>
									<TableHead>Banned</TableHead>
									<TableHead>Total banned</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{(data.jails ?? []).length === 0 ? (
									<TableRow>
										<TableCell
											colSpan={4}
											className="text-center text-muted-foreground"
										>
											No active jails
										</TableCell>
									</TableRow>
								) : (
									(data.jails ?? []).map((jail) => (
										<TableRow key={jail.name}>
											<TableCell className="font-medium">{jail.name}</TableCell>
											<TableCell className="tabular-nums">
												{jail.currentlyFailed}
											</TableCell>
											<TableCell className="tabular-nums">
												{jail.currentlyBanned}
											</TableCell>
											<TableCell className="tabular-nums">
												{jail.totalBanned}
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>
				</>
			)}
		</div>
	);
};
