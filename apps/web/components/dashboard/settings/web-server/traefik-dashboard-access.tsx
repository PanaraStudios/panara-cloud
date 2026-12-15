"use client";

import { api } from "@panara-cloud/backend/api";
import { useAction, useQuery } from "convex/react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { ToggleVisibilityInput } from "@/components/shared/toggle-visibility-input";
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
import { errorMessage } from "@/lib/auth/errors";
import { hostId, useWaitForJob } from "../servers/host-jobs";

export const DASHBOARD_PASSWORD_NOTE =
	"The dashboard is protected by a password. You will find it here once the dashboard is on.";

interface Props {
	serverId?: string;
}

/** Where the Traefik dashboard is and what signs in to it; nothing while
    the dashboard is off. */
export const TraefikDashboardAccess = ({ serverId }: Props) => {
	const id = useId();
	const access = useQuery(api.infra.webServer.getDashboardAccess, {
		serverId: hostId(serverId),
	});
	const regenerate = useAction(api.infra.webServer.regenerateDashboardPassword);
	const waitForJob = useWaitForJob();
	const [isGenerating, setIsGenerating] = useState(false);
	if (!access) return null;

	const generate = async () => {
		setIsGenerating(true);
		try {
			await waitForJob(await regenerate({ serverId: hostId(serverId) }));
			toast.success("The dashboard has a new password");
		} catch (error) {
			toast.error(errorMessage(error) || "Could not change the password");
		} finally {
			setIsGenerating(false);
		}
	};

	return (
		<div className="flex flex-col gap-4 text-left">
			<p>The dashboard is protected by this password.</p>
			<div className="flex flex-col gap-2">
				<Label htmlFor={`${id}-address`}>Address</Label>
				<Input
					id={`${id}-address`}
					enableCopyButton
					disabled
					value={`http://127.0.0.1:${access.port}/dashboard/`}
				/>
				<p className="text-muted-foreground text-xs">
					It opens on the server only. To open it from your computer, forward
					port {access.port} over SSH first.
				</p>
			</div>
			<div className="flex flex-col gap-2">
				<Label htmlFor={`${id}-user`}>User name</Label>
				<Input
					id={`${id}-user`}
					enableCopyButton
					disabled
					value={access.user}
				/>
			</div>
			<div className="flex flex-col gap-2">
				<Label htmlFor={`${id}-password`}>Password</Label>
				<ToggleVisibilityInput
					id={`${id}-password`}
					disabled
					value={access.password}
				/>
			</div>
			<div>
				<Button
					type="button"
					variant="outline"
					isLoading={isGenerating}
					onClick={generate}
				>
					Generate a new password
				</Button>
			</div>
		</div>
	);
};

/** The dashboard's sign-in details, with the way to switch it off. */
export const TraefikDashboardDialog = ({
	serverId,
	open,
	onOpenChange,
}: Props & { open: boolean; onOpenChange: (open: boolean) => void }) => {
	const setDashboard = useAction(api.infra.webServer.setDashboard);
	const waitForJob = useWaitForJob();
	const [isDisabling, setIsDisabling] = useState(false);

	const disable = async () => {
		setIsDisabling(true);
		try {
			await waitForJob(
				await setDashboard({ serverId: hostId(serverId), enabled: false }),
			);
			toast.success("Traefik dashboard updated");
			onOpenChange(false);
		} catch (error) {
			toast.error(errorMessage(error) || "Could not disable the dashboard");
		} finally {
			setIsDisabling(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Traefik dashboard</DialogTitle>
					<DialogDescription>
						A new password or disabling the dashboard recreates Traefik's
						container, so requests to your apps may fail for a few seconds.
					</DialogDescription>
				</DialogHeader>
				<TraefikDashboardAccess serverId={serverId} />
				<DialogFooter>
					<Button
						type="button"
						variant="destructive"
						isLoading={isDisabling}
						onClick={disable}
					>
						Disable
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
