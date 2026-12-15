"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import {
	getLocalServerData,
	saveLocalServerData,
} from "@/components/dashboard/settings/web-server/local-server-config";
import type { TerminalStatus } from "@/components/dashboard/settings/web-server/terminal";
import {
	ConfigIcon,
	PermissionsIcon,
	RetryIcon,
	TerminalIcon,
} from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Form } from "@/components/ui/form";
import { TextField } from "@/components/ui-kit/form";
import { EmptyState, MoreMenu } from "@/components/ui-kit/primitives";
import { serverUrl } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import dynamic from "@/lib/router/dynamic";
import Link from "@/lib/router/link";
import { DarkWell, FootNote, StatusText } from "./server-ui";
import { useServerRef } from "./use-server";

const Terminal = dynamic(
	() =>
		import("@/components/dashboard/settings/web-server/terminal").then(
			(module) => module.Terminal,
		),
	{ ssr: false },
);

const localSchema = z.object({
	username: z
		.string()
		.trim()
		.min(1, "Enter the user to log in as, such as root"),
});

// The user the panel host's terminal logs in as lives in this browser (the
// local server config). The stored port is only used by an agent that has to
// log in to the host over SSH (one not running in Docker).
function LocalConnectionDialog({
	open,
	onOpenChange,
	onSaved,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSaved: () => void;
}) {
	const form = useForm<z.infer<typeof localSchema>>({
		defaultValues: { username: getLocalServerData().username },
		resolver: standardSchemaResolver(localSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	// Each opening starts from what this browser has saved.
	useEffect(() => {
		if (open) form.reset({ username: getLocalServerData().username });
	}, [open, form]);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Terminal user</DialogTitle>
					<DialogDescription>
						Who this browser's terminal logs in as on the panel host.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						method="post"
						id="local-terminal-connection"
						noValidate
						className="flex flex-col gap-5"
						onSubmit={form.handleSubmit((data) => {
							saveLocalServerData({ ...getLocalServerData(), ...data });
							onOpenChange(false);
							onSaved();
						})}
					>
						<TextField
							control={form.control}
							name="username"
							label="User"
							mono
							autoComplete="username"
							placeholder="root"
							hint="Kept in this browser only. Saving reconnects the terminal."
						/>
					</form>
				</Form>
				<DialogFooter>
					<Button
						type="button"
						variant="ghost"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button form="local-terminal-connection" type="submit">
						Save and reconnect
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function ServerHostTerminalPage() {
	const ref = useServerRef();
	const permissions = usePermissions();
	const [key, setKey] = useState(() => `terminal-${Date.now()}`);
	const [status, setStatus] = useState<TerminalStatus>("connecting");
	const [localOpen, setLocalOpen] = useState(false);
	const reconnect = () => setKey(`terminal-${Date.now()}`);

	if (!permissions.server.terminal) {
		return (
			<EmptyState
				icon={TerminalIcon}
				title="Not available"
				description="Your role doesn't include the server terminal."
			/>
		);
	}

	const local = ref.isLocal ? getLocalServerData() : null;
	const user = local?.username ?? ref.server?.username ?? "root";
	const port = ref.server?.port ?? 22;
	const login = ref.isLocal
		? `${user}@${ref.ipAddress ?? "…"}`
		: `${user}@${ref.ipAddress ?? "…"}:${port}`;
	const noKey = !ref.isLocal && ref.server && !ref.server.sshKeyId;

	return (
		<div className="flex h-[calc(var(--app-vh)-15.5rem)] min-h-[28rem] w-full flex-col gap-4">
			<div className="flex min-h-9 flex-wrap items-center gap-2">
				<div className="mr-auto">
					{noKey ? null : (
						<StatusText
							tone={
								status === "connected"
									? "success"
									: status === "connecting"
										? "secondary"
										: "destructive"
							}
							label={
								status === "connected"
									? login
									: status === "connecting"
										? "Connecting…"
										: "Disconnected"
							}
							className={
								status === "connected" ? "font-mono text-[13px]" : undefined
							}
						/>
					)}
				</div>
				<Button variant="outline" onClick={reconnect} disabled={!!noKey}>
					<RetryIcon data-icon="inline-start" />
					Reconnect
				</Button>
				<MoreMenu>
					{ref.isLocal ? (
						<DropdownMenuItem onClick={() => setLocalOpen(true)}>
							<PermissionsIcon />
							Terminal user…
						</DropdownMenuItem>
					) : null}
					<DropdownMenuItem
						nativeButton={false}
						render={<Link href={serverUrl(ref.routeId, "settings")} />}
					>
						<ConfigIcon />
						Server settings
					</DropdownMenuItem>
				</MoreMenu>
			</div>
			{noKey ? (
				<EmptyState
					icon={TerminalIcon}
					title="No SSH key"
					description="Assign an SSH key to this server before opening a terminal."
				>
					<Button
						variant="outline"
						size="sm"
						nativeButton={false}
						render={
							<Link href={serverUrl(ref.routeId, "settings/connection")} />
						}
					>
						Connection settings
					</Button>
				</EmptyState>
			) : (
				<DarkWell className="min-h-0 flex-1 p-4">
					<Terminal
						id="host-terminal"
						key={key}
						serverId={ref.terminalId}
						onStatus={setStatus}
					/>
				</DarkWell>
			)}
			<div className="flex items-center justify-between gap-4">
				<FootNote>
					Full shell on the server as{" "}
					<span className="font-mono text-[13px]">{user}</span>. The session
					ends when you leave this page.
				</FootNote>
				<span className="hidden font-mono text-muted-foreground text-xs sm:inline">
					⌘C copy selection
				</span>
			</div>
			{ref.isLocal ? (
				<LocalConnectionDialog
					open={localOpen}
					onOpenChange={setLocalOpen}
					onSaved={reconnect}
				/>
			) : null}
		</div>
	);
}
