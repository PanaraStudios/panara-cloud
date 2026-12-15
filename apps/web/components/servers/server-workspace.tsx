"use client";

import { ServerIcon } from "@/components/glyphs";
import { PanelMark } from "@/components/icons/server-icons";
import { SectionMenu } from "@/components/shell/section-menu";
import { Skeleton } from "@/components/ui/skeleton";
import {
	AccessDeniedState,
	NestedPage,
	NotFoundState,
} from "@/components/ui-kit/primitives";
import { serverNav, visibleItems } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import {
	ServerHeader,
	ServerHeaderSlots,
	useServerStatus,
} from "./overview-header";
import { StatusText } from "./server-ui";
import {
	needsSetup,
	type ServerRef,
	serverStatus,
	useServerRef,
} from "./use-server";

/** The server's menu in the second sidebar: its sections, with Traefik,
    Monitoring and Settings opening their own pages. */
function ServerSectionMenu({
	refInfo,
	setUp,
}: {
	refInfo: ServerRef;
	setUp: boolean;
}) {
	const permissions = usePermissions();
	const status = useServerStatus(refInfo);
	const name = refInfo.name ?? "Server";
	return (
		<SectionMenu
			menu={{
				label: name,
				head: {
					mark: refInfo.isLocal ? <PanelMark /> : <ServerIcon />,
					title: name,
					detail: <StatusText {...status} className="gap-1.5 text-xs" />,
				},
				groups: [
					{
						items: visibleItems(
							serverNav(refInfo.routeId, { setUp }),
							permissions,
						).map((item) => ({
							title: item.title,
							href: item.url,
							icon: item.icon,
							inPage: item.title === "Settings",
							children: item.children?.map((child) => ({
								title: child.title,
								href: child.url,
								icon: child.icon,
							})),
						})),
					},
				],
			}}
		/>
	);
}

/** Loads the server for every page under `/servers/[serverId]`, renders its
    header above them and its menu in the second sidebar. A member whose
    role doesn't include servers gets one page saying so on every one of
    them, and no query runs. A server that isn't set up yet has only
    Overview, Terminal and Settings. */
export function ServerWorkspace({ children }: { children: React.ReactNode }) {
	const ref = useServerRef();
	// A server that can't be opened still says where this is.
	const unavailable = (
		<SectionMenu
			menu={{
				label: "Server",
				back: { label: "Servers", href: "/servers" },
				head: {
					mark: <ServerIcon />,
					title: "Server",
					detail: "Not available",
				},
				groups: [],
			}}
		/>
	);
	if (ref.denied) {
		return (
			<>
				{unavailable}
				<AccessDeniedState what="this server" />
			</>
		);
	}
	if (ref.found === undefined) {
		return (
			<div className="flex flex-col gap-6" aria-busy="true">
				<Skeleton className="h-7 w-56" />
				<Skeleton className="h-48 w-full" />
			</div>
		);
	}
	if (!ref.found)
		return (
			<>
				{unavailable}
				<NotFoundState icon={ServerIcon} noun="server" backHref="/servers" />
			</>
		);
	const setUp =
		ref.isLocal || !ref.server || !needsSetup(serverStatus(ref.server));
	return (
		<ServerHeaderSlots key={ref.routeId}>
			<ServerSectionMenu refInfo={ref} setUp={setUp} />
			<div className="flex w-full flex-1 flex-col gap-6">
				<ServerHeader refInfo={ref} />
				{/* The server is the page's h1; a header inside a section is an h2. */}
				<NestedPage>{children}</NestedPage>
			</div>
		</ServerHeaderSlots>
	);
}
