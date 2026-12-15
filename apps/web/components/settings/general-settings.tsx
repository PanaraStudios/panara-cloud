"use client";

import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { formatDistanceToNow } from "date-fns";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ShowBackups } from "@/components/dashboard/database/backups/show-backups";
import { useWaitForOp } from "@/components/dashboard/settings/servers/host-jobs";
import { PanelDomainForm } from "@/components/dashboard/settings/web-domain";
import {
	type UpdateData,
	usePanelStatus,
	useRunPanelAction,
} from "@/components/dashboard/settings/web-server/panel-actions";
import { TogglePanelPort } from "@/components/dashboard/settings/web-server/toggle-panel-port";
import { UpdateServerIp } from "@/components/dashboard/settings/web-server/update-server-ip";
import { PANEL_BACKUPS_ID } from "@/components/dashboard/setup/use-panel-setup";
import {
	AddIcon,
	ArrowRightIcon,
	ClearIcon,
	DeleteIcon,
	RefreshIcon,
	RetryIcon,
} from "@/components/glyphs";
import { AlertBlock } from "@/components/shared/alert-block";
import { AddOrganization } from "@/components/shell/add-organization";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
	MonoValue,
	NestedPage,
	TypeToConfirmDialog,
} from "@/components/ui-kit/primitives";
import { AvailableUpdate } from "@/components/whats-new/available-update";
import { ChangelogButton } from "@/components/whats-new/changelog-button";
import { BUNDLED_VERSION } from "@/components/whats-new/version";
import { authClient, authResult } from "@/lib/auth/client";
import { errorMessage } from "@/lib/auth/errors";
import { useCurrentUser } from "@/lib/current-user";
import { GENERAL_SECTION_URLS } from "@/lib/navigation";
import { useIsInstanceAdmin, useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import {
	FieldGrid,
	FormError,
	FormSection,
	SectionPage,
	SettingRow,
	SettingRows,
} from "./form-kit";

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = "image/png,image/jpeg,image/gif,image/webp";

function LogoDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { active } = useOrganization();
	const generateUploadUrl = useMutation(api.account.generateLogoUploadUrl);
	const updateLogo = useMutation(api.account.updateLogo);
	const picker = useRef<HTMLInputElement>(null);
	const [file, setFile] = useState<File | null>(null);
	const [url, setUrl] = useState("");
	const [pending, setPending] = useState(false);
	const picked = useMemo(
		() => (file ? URL.createObjectURL(file) : null),
		[file],
	);
	useEffect(() => {
		if (!picked) return;
		return () => URL.revokeObjectURL(picked);
	}, [picked]);
	const typed = /^https?:\/\/\S+$/i.test(url.trim()) ? url.trim() : null;
	const preview = picked ?? typed ?? active.logo;

	const save = async (remove = false) => {
		setPending(true);
		try {
			let storageId: Id<"_storage"> | undefined;
			if (file && !remove) {
				const response = await fetch(
					await generateUploadUrl({ organizationId: active.id }),
					{
						method: "POST",
						headers: { "Content-Type": file.type },
						body: file,
					},
				);
				if (!response.ok) throw new Error("The upload failed. Try again.");
				storageId = (await response.json()).storageId;
			}
			const result = await updateLogo({
				organizationId: active.id,
				...(storageId ? { storageId } : { logo: remove ? null : typed }),
			});
			if (result.error) throw new Error(result.error);
			toast.success(remove ? "Logo removed" : "Logo updated");
			onOpenChange(false);
		} catch (error) {
			toast.error(errorMessage(error));
		} finally {
			setPending(false);
		}
	};
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Organization logo</DialogTitle>
					<DialogDescription>
						Shown in the sidebar, invitations and emails.
					</DialogDescription>
				</DialogHeader>
				<form
					method="post"
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void save();
					}}
				>
					<div className="flex items-center gap-3">
						<span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted font-semibold text-lg text-muted-foreground">
							{preview ? (
								<img src={preview} alt="" className="size-full object-cover" />
							) : (
								active.name.charAt(0).toUpperCase()
							)}
						</span>
						<div className="flex min-w-0 flex-col items-start gap-1.5">
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={pending}
								onClick={() => picker.current?.click()}
							>
								{file ? "Upload another image" : "Upload image"}
							</Button>
							<p className="truncate text-[13px] text-muted-foreground">
								{file ? file.name : "PNG, JPEG, GIF or WebP, up to 2 MB."}
							</p>
						</div>
						<input
							ref={picker}
							type="file"
							accept={LOGO_TYPES}
							className="hidden"
							onChange={(event) => {
								const next = event.target.files?.[0];
								event.target.value = "";
								if (!next) return;
								if (next.size > LOGO_MAX_BYTES) {
									toast.error("Image size must be less than 2MB");
									return;
								}
								setFile(next);
								setUrl("");
							}}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor="organization-logo">Or use an image URL</Label>
						<Input
							id="organization-logo"
							type="url"
							placeholder="https://example.com/logo.png"
							value={url}
							onChange={(event) => {
								setUrl(event.target.value);
								setFile(null);
							}}
						/>
					</div>
					<DialogFooter>
						{active.logo ? (
							<Button
								type="button"
								variant="ghost"
								className="mr-auto"
								disabled={pending}
								onClick={() => void save(true)}
							>
								Remove
							</Button>
						) : null}
						<Button
							type="submit"
							isLoading={pending}
							disabled={!file && !typed}
						>
							Save logo
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function OrganizationSection() {
	const { active, organizations } = useOrganization();
	const permissions = usePermissions();
	const router = useRouter();
	const [deleting, setDeleting] = useState(false);
	// Whoever owns one organization keeps it: there is nowhere else to land.
	const owned = organizations.filter((org) => org.role === "owner").length;
	const [name, setName] = useState(active.name);
	const [synced, setSynced] = useState(active.name);
	const [pending, setPending] = useState(false);
	const [logoOpen, setLogoOpen] = useState(false);
	const [adding, setAdding] = useState(false);
	const instanceAdmin = useIsInstanceAdmin();
	if (synced !== active.name) {
		setSynced(active.name);
		setName(active.name);
	}
	const canEdit = permissions.organization.update;
	const trimmed = name.trim();

	return (
		<FormSection
			title="Organization"
			description="Shown in the sidebar, invitations and emails."
		>
			<form
				method="post"
				className="flex flex-col gap-4"
				onSubmit={async (event) => {
					event.preventDefault();
					if (!trimmed || trimmed === active.name) return;
					setPending(true);
					try {
						await authResult(
							authClient.organization.update({
								organizationId: active.id,
								data: { name: trimmed },
							}),
						);
						toast.success("Organization renamed");
					} catch (error) {
						toast.error(errorMessage(error));
					} finally {
						setPending(false);
					}
				}}
			>
				<FieldGrid>
					<div className="flex flex-col gap-2">
						<span className="font-medium text-sm leading-none">Logo</span>
						<div className="flex items-center gap-3">
							<span className="flex size-control shrink-0 items-center justify-center overflow-hidden rounded-lg bg-foreground font-semibold text-background">
								{active.logo ? (
									<img
										src={active.logo}
										alt=""
										className="size-full object-cover"
									/>
								) : (
									active.name.charAt(0).toUpperCase()
								)}
							</span>
							{canEdit ? (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => setLogoOpen(true)}
								>
									Change logo
								</Button>
							) : null}
						</div>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor="organization-name">Name</Label>
						<Input
							id="organization-name"
							value={name}
							disabled={!canEdit}
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
				</FieldGrid>
				{canEdit ? (
					<div className="flex justify-end">
						<Button
							type="submit"
							size="sm"
							isLoading={pending}
							disabled={!trimmed || trimmed === active.name}
						>
							Save
						</Button>
					</div>
				) : null}
			</form>
			{instanceAdmin || active.role === "owner" ? (
				<SettingRows className="mt-4">
					{instanceAdmin ? (
						<SettingRow
							title="Add another organization"
							description="Its own projects, servers and members on this panel."
						>
							<Button
								variant="outline"
								size="sm"
								onClick={() => setAdding(true)}
							>
								<AddIcon data-icon="inline-start" />
								Add organization
							</Button>
						</SettingRow>
					) : null}
					{active.role === "owner" ? (
						<SettingRow
							title="Delete this organization"
							description="You lose its projects, servers and settings. This can't be undone."
						>
							<Button
								variant="outline"
								size="sm"
								disabledReason={
									owned > 1 ? null : "You own no other organization"
								}
								onClick={() => setDeleting(true)}
							>
								<DeleteIcon data-icon="inline-start" />
								Delete organization
							</Button>
						</SettingRow>
					) : null}
				</SettingRows>
			) : null}
			{logoOpen ? <LogoDialog open onOpenChange={setLogoOpen} /> : null}
			{adding ? <AddOrganization open onOpenChange={setAdding} /> : null}
			<TypeToConfirmDialog
				open={deleting}
				onOpenChange={setDeleting}
				title="Delete organization?"
				description="You lose its projects, servers and settings. This can't be undone."
				phrase={active.name}
				confirmLabel="Delete organization"
				onConfirm={async () => {
					try {
						await authResult(
							authClient.organization.delete({ organizationId: active.id }),
						);
						toast.success("Organization deleted");
						router.push("/");
					} catch (error) {
						toast.error(
							errorMessage(error) || "Couldn't delete the organization",
						);
					}
				}}
			/>
		</FormSection>
	);
}

/** Settings → General: the organization's name and logo. */
export function OrganizationSettings() {
	const router = useRouter();
	// Links into the old one-page General (`/settings/general#panel-backups`).
	useEffect(() => {
		const moved = GENERAL_SECTION_URLS[window.location.hash.slice(1)];
		if (moved) router.replace(moved);
	}, [router]);
	return (
		<SectionPage
			title="General"
			description="Your organization's name and logo."
		>
			<OrganizationSection />
		</SectionPage>
	);
}

/** Settings → Domain: where the panel opens. */
export function PanelDomainSettings() {
	const web = useQuery(api.infra.webServer.get);
	const panelPort = usePanelStatus({ refreshOnMount: false }).data?.panelPort;
	return (
		<SectionPage>
			<FormSection
				title="Panel domain"
				description="Where people open Panara Cloud. Saving routes the domain without restarting Traefik; applications keep answering."
				className="gap-8"
			>
				<PanelDomainForm />
				<SettingRows>
					<SettingRow
						title="Server IP"
						description={
							web?.serverIp ? (
								<MonoValue copyValue={web.serverIp}>{web.serverIp}</MonoValue>
							) : (
								"Not set"
							)
						}
					>
						<UpdateServerIp>
							<Button variant="outline" size="sm">
								Update IP
							</Button>
						</UpdateServerIp>
					</SettingRow>
					<SettingRow
						title={
							panelPort
								? `Direct access on port ${panelPort}`
								: "Direct access on the panel's port"
						}
						description="Turn off once the panel domain works, so the panel is only reachable through it."
					>
						<TogglePanelPort asButton />
					</SettingRow>
				</SettingRows>
			</FormSection>
		</SectionPage>
	);
}

/** Settings → Updates: the installed version and rarely needed actions. */
export function PanelUpdatesSettings() {
	const { data: panel } = usePanelStatus();
	const view = useQuery(api.updates.view, {});
	const setAutoCheck = useMutation(api.updates.setAutoCheck);
	const { active } = useOrganization();
	const runPanelAction = useRunPanelAction();
	const runAction = useMutation(api.infra.panel.runAction);
	const waitForOp = useWaitForOp();
	const clearQueue = useMutation(api.infra.cleanup.cancelQueuedDeployments);
	const lastUpdate = useQuery(api.infra.panel.lastUpdate, {});
	const [reloading, setReloading] = useState(false);
	const [checking, setChecking] = useState(false);
	const update = view?.update ?? null;
	const version = view?.version ?? panel?.version ?? update?.currentVersion;
	const updateRunning =
		lastUpdate?.status === "queued" || lastUpdate?.status === "running";
	const updateFailed =
		lastUpdate?.status === "failed" || lastUpdate?.status === "cancelled";
	const check = async () => {
		setChecking(true);
		try {
			let jobId: Id<"jobs">;
			try {
				jobId = await runAction({
					action: { type: "checkUpdate" },
					currentHost: window.location.host,
				});
			} catch (error) {
				// A check already running, or one a moment ago: not a failure.
				toast.info(errorMessage(error));
				return;
			}
			const result = await waitForOp<UpdateData>(jobId);
			if (result.updateAvailable && result.latestVersion) {
				toast.success(`Version ${result.latestVersion} is available`);
			} else {
				toast.info("No updates available");
			}
		} catch (error) {
			toast.error("The update check failed", {
				description: errorMessage(error),
			});
		} finally {
			setChecking(false);
		}
	};
	return (
		<SectionPage>
			<FormSection
				title="Updates"
				description="The installed version, new releases and a few rarely needed actions."
			>
				{update ? (
					<AvailableUpdate
						update={update}
						version={version ?? null}
						running={updateRunning}
						retry={updateFailed}
					/>
				) : null}
				{updateRunning ? (
					<p className="pb-4 text-muted-foreground text-sm">
						An update is running. The panel reloads when it is done.
					</p>
				) : null}
				{update?.error ? (
					<FormError
						className="pb-4"
						title="The last check failed"
						message={update.error}
					/>
				) : null}
				{updateFailed && lastUpdate ? (
					<div className="pb-4">
						<AlertBlock type="error">
							{`The last update, ${formatDistanceToNow(
								lastUpdate.finishedAt ?? lastUpdate.requestedAt,
								{ addSuffix: true },
							)}, ${lastUpdate.status === "cancelled" ? "was cancelled" : "failed"}. ${
								lastUpdate.error ??
								"No reason was reported; the agent's log has more (docker service logs panara-cloud-agent)."
							}`}
						</AlertBlock>
					</div>
				) : null}
				<SettingRows>
					<SettingRow
						title="Version"
						description={
							<span className="flex flex-col gap-1">
								<span>
									{version ? <MonoValue>{version}</MonoValue> : "Unknown"}
									{update?.releaseTag && update.releaseTag !== "latest"
										? ` (${update.releaseTag})`
										: null}
									{" · "}
									<Link
										href="/whats-new"
										className="underline underline-offset-2"
									>
										What's new
									</Link>
								</span>
								{update ? (
									<span>
										{update.checking
											? "Checking now."
											: update.checkedAt
												? `Checked ${formatDistanceToNow(update.checkedAt, { addSuffix: true })}.`
												: "Not checked yet."}
									</span>
								) : null}
							</span>
						}
					>
						<ChangelogButton
							version={
								update?.updateAvailable && update.latestVersion
									? update.latestVersion
									: (version ?? BUNDLED_VERSION)
							}
						/>
						{update ? (
							<Button
								variant="outline"
								size="sm"
								onClick={() => void check()}
								isLoading={checking || update.checking}
								disabledReason={updateRunning ? "An update is running" : null}
							>
								{checking || update.checking ? null : (
									<RefreshIcon data-icon="inline-start" />
								)}
								Check for updates
							</Button>
						) : null}
					</SettingRow>
					{update ? (
						<SettingRow
							title="Automatically check for updates"
							htmlFor="autoCheckUpdatesToggle"
							description="Looks for a release every six hours. Checking never installs."
						>
							<Switch
								id="autoCheckUpdatesToggle"
								checked={update.autoCheck}
								onCheckedChange={(checked) => {
									setAutoCheck({ enabled: checked }).catch((error) => {
										toast.error(errorMessage(error));
									});
								}}
							/>
						</SettingRow>
					) : null}
					<SettingRow
						title="Reload panel"
						description="Restarts the web process. Sessions stay signed in."
					>
						<ConfirmAction
							title="Reload the panel?"
							description="The web process restarts; the page reconnects in a few seconds."
							confirmLabel="Reload"
							onConfirm={async () => {
								setReloading(true);
								try {
									await runPanelAction({ type: "reload" });
									toast.success("Panel reloaded");
								} catch (error) {
									toast.error(errorMessage(error));
								} finally {
									setReloading(false);
								}
							}}
						>
							<Button variant="outline" size="sm" isLoading={reloading}>
								{reloading ? null : <RetryIcon data-icon="inline-start" />}
								Reload
							</Button>
						</ConfirmAction>
					</SettingRow>
					<SettingRow
						title="Clear the deployment queue"
						description="Cancels queued deployments. Running ones finish."
					>
						<ConfirmAction
							title="Clear the deployment queue?"
							description="Every queued deployment in this organization is cancelled."
							confirmLabel="Clear queue"
							onConfirm={async () => {
								try {
									await clearQueue({ organizationId: active.id });
									toast.success("Deployment queue cleared");
								} catch (error) {
									toast.error(errorMessage(error));
								}
							}}
						>
							<Button variant="outline" size="sm">
								<ClearIcon data-icon="inline-start" />
								Clear queue
							</Button>
						</ConfirmAction>
					</SettingRow>
					<SettingRow
						title="Panel logs, terminal and GPU setup"
						description="Full pages under Servers → Panara Cloud host."
					>
						<Button
							variant="outline"
							size="sm"
							nativeButton={false}
							render={<Link href="/servers/local" />}
						>
							Open the host
							<ArrowRightIcon data-icon="inline-end" />
						</Button>
					</SettingRow>
				</SettingRows>
			</FormSection>
		</SectionPage>
	);
}

/** Settings → Backups: backups of the panel's own data. */
export function PanelBackupsSettings() {
	const user = useCurrentUser();
	return (
		<SectionPage>
			<FormSection
				id={PANEL_BACKUPS_ID}
				title="Panel backups"
				description="Scheduled backups of the panel's own data to S3 storage."
			>
				<NestedPage>
					<ShowBackups
						id={user?.id ?? ""}
						databaseType="web-server"
						backupType="database"
						embedded
					/>
				</NestedPage>
			</FormSection>
		</SectionPage>
	);
}

function ConfirmAction({
	title,
	description,
	confirmLabel,
	onConfirm,
	children,
}: {
	title: string;
	description: string;
	confirmLabel: string;
	onConfirm: () => Promise<void> | void;
	children: React.ReactElement;
}) {
	return (
		<AlertDialog>
			<AlertDialogTrigger render={children} />
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogClose
						render={<Button onClick={() => void onConfirm()} />}
					>
						{confirmLabel}
					</AlertDialogClose>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
