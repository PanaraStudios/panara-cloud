"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { format, formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { ConnectIcon } from "@/components/glyphs";
import { LogoTile } from "@/components/icons/settings-icons";
import { ListLoading } from "@/components/settings/form-kit";
import { TableCell, TableRow } from "@/components/ui/table";
import { ResourceTable, Section, Th } from "@/components/ui-kit/primitives";
import { RowMenu, SettingsEmpty } from "@/components/ui-kit/settings-list";
import { errorMessage } from "@/lib/auth/errors";

const SCOPE_LABELS: Record<string, string> = {
	"mcp:read": "Read",
	"mcp:write": "Changes",
	"mcp:sandbox": "Sandbox commands",
};

export function ShowConnectedApps() {
	const { isAuthenticated } = useConvexAuth();
	const apps = useQuery(
		api.platform.oauth.listMine,
		isAuthenticated ? {} : "skip",
	);
	const disconnect = useMutation(api.platform.oauth.revoke);

	return (
		<Section
			title="Connected apps"
			hint="AI apps you signed in to with your Panara Cloud account"
		>
			{apps === undefined ? (
				<ListLoading />
			) : apps.length === 0 ? (
				<SettingsEmpty
					icon={ConnectIcon}
					title="No connected apps"
					description="Add the MCP server URL below as a connector in an AI app and sign in; it shows up here."
				/>
			) : (
				<ResourceTable
					headers={
						<>
							<Th>App</Th>
							<Th>Organization</Th>
							<Th>Allowed</Th>
							<Th>Last used</Th>
							<Th>Connected</Th>
							<Th className="w-12" />
						</>
					}
				>
					{apps.map((app) => (
						<TableRow key={app._id}>
							<TableCell>
								<span className="flex items-center gap-3 font-medium">
									<LogoTile glyph>
										<ConnectIcon />
									</LogoTile>
									{app.clientName}
								</span>
							</TableCell>
							<TableCell className="text-muted-foreground">
								{app.organizationName ?? app.organizationId}
							</TableCell>
							<TableCell>
								{app.scopes
									.map((scope) => SCOPE_LABELS[scope] ?? scope)
									.join(", ")}
							</TableCell>
							<TableCell className="text-muted-foreground">
								{app.lastUsedAt
									? `${formatDistanceToNow(new Date(app.lastUsedAt))} ago`
									: "Never"}
							</TableCell>
							<TableCell className="text-muted-foreground">
								{format(new Date(app.connectedAt), "MMM d")}
							</TableCell>
							<TableCell className="text-right">
								<RowMenu
									label={app.clientName}
									deleteLabel="Disconnect"
									deleteTitle="Disconnect this app?"
									deleteDescription="The app loses access at once. To use it again, connect it again from the app."
									onDelete={async () => {
										try {
											await disconnect({ grantId: app._id });
											toast.success("App disconnected");
										} catch (error) {
											toast.error(errorMessage(error));
										}
									}}
								/>
							</TableCell>
						</TableRow>
					))}
				</ResourceTable>
			)}
		</Section>
	);
}
