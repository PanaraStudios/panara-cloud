"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { ProtectedIcon, UnprotectedIcon } from "@/components/glyphs";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";
import Link from "@/lib/router/link";
import { FormSection, SectionPage, SettingRow, SettingRows } from "./form-kit";

const COVERED = [
	"deleting projects, environments, services, servers or the organization",
	"opening a terminal (server, container or sandbox) or the file browser",
	"creating, changing, turning on or running scheduled commands",
	"rebuilding a database, changing its password, restoring a backup over a service or the panel, deleting backup schedules and Docker volumes",
	"adding people (invitations and accounts with a password), removing members, changing roles and permissions",
	"creating or revoking API keys and regenerating deploy webhooks",
	"exporting a project with a passphrase (the export holds its secrets)",
	"adding, editing or deleting SSH keys, registries, Git providers, secret managers, notifications, S3 destinations, DNS providers and telemetry providers",
	"changing DNS records, and choosing where a server's logs and metrics are shipped",
	"adding a server, changing a server's address, port, user or SSH key, and resetting its trusted host key",
	"reading a server's Swarm join tokens, and inspecting its containers, images or volumes (their environment and options can hold secrets)",
	"changing environment variables of projects, environments and services (template imports included), server setup scripts and basic auth users, and removing domains",
	"changing the Traefik configuration, adding bind mounts, and compose files that add host access",
	"in the panel's own organization: any change to a service's configuration other than its name, description and icon (source, image, build, commands, environment, ports, mounts, domains and routing, networks, swarm and resource settings, previews, backups, patches, uploads, template imports, rollbacks to an earlier version, and moves to another environment or server), importing or duplicating projects into it, and a new address, port, user or SSH key for any server that runs one of its services",
	"in the panel's own organization: changes to the Panara Cloud server and the instance's settings (the panel's domain, IP address, updates, automatic update checks and restarts, account email, the template catalog address, remote-servers-only, build settings, panel backups, certificates, networks, Docker actions other than listing containers and inspecting networks and nodes, Docker clean-up, Traefik, GPU and server setup, monitoring, the access log, testing an S3 destination at a new address, creating sandboxes, placing a service on the Panara Cloud server, and creating organizations)",
	"changing this setting",
];

/** Organization settings → Security: "Confirm identity for dangerous
    actions" for owners and admins. */
export function OrganizationSecurityPage() {
	const { active } = useOrganization();
	const { isAuthenticated } = useConvexAuth();
	const settings = useQuery(
		api.security.settings,
		isAuthenticated ? { organizationId: active.id } : "skip",
	);
	const setRequireStepUp = useMutation(api.security.setRequireStepUp);
	const [pending, setPending] = useState(false);
	const [confirmOff, setConfirmOff] = useState(false);
	const switchId = useId();

	const save = async (enabled: boolean) => {
		setPending(true);
		try {
			await setRequireStepUp({ organizationId: active.id, enabled });
			toast.success(
				enabled
					? "Dangerous actions now ask to confirm your identity"
					: "Dangerous actions no longer ask to confirm your identity",
			);
		} catch (error) {
			toast.error(errorMessage(error));
		} finally {
			setPending(false);
		}
	};

	return (
		<SectionPage
			title="Security"
			description={`How ${active.name} protects its most dangerous actions.`}
		>
			<FormSection title="Security">
				<SettingRows>
					<SettingRow
						htmlFor={switchId}
						title="Confirm identity for dangerous actions"
						description={
							<>
								Everyone in this organization confirms with their password, a
								passkey or an authenticator code before a dangerous action. A
								confirmation lasts 5 minutes in this organization, and a sign-in
								from the last 5 minutes counts as one. API keys are never asked,
								including keys created before this setting was turned on. Each
								confirmation is recorded in the{" "}
								<Link href="/settings/audit-log" className="underline">
									audit log
								</Link>
								.
							</>
						}
					>
						<Switch
							id={switchId}
							checked={settings?.requireStepUp ?? false}
							disabled={pending || settings === undefined}
							onCheckedChange={(next) => {
								if (next) void save(true);
								else setConfirmOff(true);
							}}
						/>
					</SettingRow>
				</SettingRows>
				<div className="flex flex-col gap-2 text-sm">
					<p className="flex items-center gap-2 font-medium">
						<ProtectedIcon
							aria-hidden="true"
							className="size-4 text-muted-foreground"
						/>
						Asks before
					</p>
					<ul className="list-disc space-y-1 pl-10 text-muted-foreground">
						{COVERED.map((item) => (
							<li key={item}>{item}</li>
						))}
					</ul>
					<p className="text-muted-foreground">
						Whatever this setting, no service can mount a volume named
						panara-cloud-convex-data or panara-cloud-docker-config, which hold
						the panel itself. Other volume names starting with panara-cloud,
						panara_cloud, panara.cloud or panaracloud, in any case, are only for
						the instance administrator.
					</p>
					<p className="text-muted-foreground">
						Deactivating an account, creating a password reset link or deleting
						an account always needs a recent sign-in, since the account can
						belong to other organizations. The instance administrator can't
						leave the panel's own organization or be removed from it, and it
						can't be deleted.
					</p>
				</div>
			</FormSection>
			<AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Stop confirming identity?</AlertDialogTitle>
						<AlertDialogDescription>
							Anyone with a signed-in session in {active.name} could then delete
							projects, servers or members without proving who they are. You
							confirm your own identity once more to turn it off.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep it on</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								setConfirmOff(false);
								void save(false);
							}}
						>
							<UnprotectedIcon data-icon="inline-start" />
							Turn off
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</SectionPage>
	);
}
