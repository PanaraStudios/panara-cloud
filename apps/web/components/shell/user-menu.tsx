"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useQuery } from "convex/react";
import { useTheme } from "next-themes";
import { useState } from "react";
import {
	DarkIcon,
	DeviceIcon,
	GoToIcon,
	LightIcon,
	LogsIcon,
	NotificationsIcon,
	OrganizationIcon,
	ShortcutsIcon,
	SignOutIcon,
	ThemeIcon,
	UpdateIcon,
	WhatsNewIcon,
} from "@/components/glyphs";
import { AddOrganization } from "@/components/shell/add-organization";
import { signOutTo } from "@/components/sign-out-button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui-kit/primitives";
import { BUNDLED_VERSION } from "@/components/whats-new/version";
import { accountNav } from "@/lib/navigation";
import { useIsInstanceAdmin, useOrganization } from "@/lib/organization";
import { publicChangelogLink } from "@/lib/public-changelog";
import Link from "@/lib/router/link";
import { SEASONS } from "@/lib/seasons";
import { setFestiveHeader, useSeason } from "@/lib/use-season";
import { HeaderButton, useAvailableUpdate } from "./header-controls";
import { usePendingInvitations } from "./invitations-bell";

export type MenuAccount = { name: string; email: string; image: string | null };

function initials(account: MenuAccount) {
	const source = account.name.trim() || account.email;
	return source
		.split(/[\s@.]+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase())
		.join("");
}

const APPEARANCE_OPTIONS = [
	{ theme: "light", label: "Light", Icon: LightIcon },
	{ theme: "dark", label: "Dark", Icon: DarkIcon },
	{ theme: "system", label: "System", Icon: DeviceIcon },
] as const;

/* One row: the name of the setting, and the three themes as a segmented
   control at its end. They are menu radio items, so arrow keys, Enter and
   assistive tech all reach them. The menu stays open so the change is
   visible before it closes. */
function ThemeRow() {
	const { theme, setTheme } = useTheme();
	return (
		<DropdownMenuGroup className="flex-row items-center gap-2 px-2 py-1">
			<ThemeIcon className="size-4 shrink-0" aria-hidden />
			<DropdownMenuLabel className="flex-1 p-0 font-normal text-foreground text-sm">
				Theme
			</DropdownMenuLabel>
			<DropdownMenuRadioGroup
				value={theme ?? ""}
				onValueChange={(next) => setTheme(String(next))}
				className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5 dark:bg-field"
			>
				{APPEARANCE_OPTIONS.map(({ theme: value, label, Icon }) => (
					<MenuPrimitive.RadioItem
						key={value}
						value={value}
						closeOnClick={false}
						aria-label={label}
						title={label}
						className="flex h-6 w-8 cursor-default items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-checked:bg-card data-checked:text-foreground data-checked:shadow-card dark:data-checked:bg-white/12 data-highlighted:text-foreground [&_svg]:size-3.5"
					>
						<Icon />
					</MenuPrimitive.RadioItem>
				))}
			</DropdownMenuRadioGroup>
		</DropdownMenuGroup>
	);
}

/* Only on a festival's days: the header's decoration, on or off for this
   browser. */
function FestiveRow() {
	const { season, shown } = useSeason();
	if (!season) return null;
	return (
		<DropdownMenuCheckboxItem
			autoIcon={false}
			checked={shown}
			closeOnClick={false}
			onCheckedChange={(on) => setFestiveHeader(on)}
		>
			<WhatsNewIcon />
			{SEASONS[season]} header
		</DropdownMenuCheckboxItem>
	);
}

function AccountAvatar({
	account,
	size,
}: {
	account: MenuAccount;
	size?: "sm";
}) {
	return (
		<Avatar size={size}>
			{account.image && <AvatarImage src={account.image} alt="" />}
			<AvatarFallback>{initials(account)}</AvatarFallback>
		</Avatar>
	);
}

// On a phone the band keeps only the menu, the mark, search and this menu,
// so what sits beside it on a wider screen is listed here instead.
function CompactItems({ onShortcuts }: { onShortcuts: () => void }) {
	const latest = useAvailableUpdate();
	const invitations = usePendingInvitations();
	return (
		<>
			<DropdownMenuGroup>
				{latest ? (
					<DropdownMenuItem render={<Link href="/whats-new" />}>
						<UpdateIcon />
						Update available
						<span className="ml-auto font-mono text-caption text-muted-foreground">
							{latest}
						</span>
					</DropdownMenuItem>
				) : null}
				{invitations.map((invitation) => (
					<DropdownMenuItem
						key={invitation.id}
						render={<Link href={`/invitation?id=${invitation.id}`} />}
					>
						<NotificationsIcon />
						<span className="min-w-0 flex-1 truncate">
							Invitation to {invitation.organizationName ?? "an organization"}
						</span>
					</DropdownMenuItem>
				))}
				<DropdownMenuItem onClick={onShortcuts}>
					<ShortcutsIcon />
					Keyboard shortcuts
				</DropdownMenuItem>
			</DropdownMenuGroup>
			<DropdownMenuSeparator />
		</>
	);
}

// opensend's avatar menu, at the end of the header band: who you are,
// personal pages, appearance and log out (confirmed).
export function UserMenu({
	account,
	compact = false,
	onShortcuts,
}: {
	account: MenuAccount;
	/** A phone's band: the update, invitations and shortcuts move in here. */
	compact?: boolean;
	onShortcuts: () => void;
}) {
	const { organizations } = useOrganization();
	const instanceAdmin = useIsInstanceAdmin();
	const [logoutOpen, setLogoutOpen] = useState(false);
	const [addOrganizationOpen, setAddOrganizationOpen] = useState(false);
	// With one organization the switcher is hidden, so its "Add organization"
	// lives here for the instance admin.
	const canAddOrganization = instanceAdmin && organizations.length === 1;
	// The login drops for a moment while a password or 2FA change renews it.
	const { isAuthenticated } = useConvexAuth();
	const view = useQuery(api.updates.view, isAuthenticated ? {} : "skip");
	const version = view?.version ?? BUNDLED_VERSION;

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<HeaderButton
							tooltip={account.name || "Account"}
							className="rounded-full"
							aria-label="Account menu"
						/>
					}
				>
					<AccountAvatar account={account} />
					<span className="sr-only">{account.email}</span>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align="end"
					side="bottom"
					sideOffset={8}
					className="w-60 max-w-[calc(100vw-1rem)]"
				>
					<DropdownMenuGroup>
						<DropdownMenuLabel className="grid font-normal text-foreground">
							<span className="truncate font-medium text-sm leading-tight">
								{account.name || "You"}
							</span>
							<span className="truncate text-muted-foreground text-xs">
								{account.email}
							</span>
						</DropdownMenuLabel>
					</DropdownMenuGroup>
					{compact ? <CompactItems onShortcuts={onShortcuts} /> : null}
					<DropdownMenuGroup className="gap-0.5">
						{accountNav.map(({ url, title, icon: Icon }) => (
							<DropdownMenuItem key={url} render={<Link href={url} />}>
								<Icon />
								{title}
							</DropdownMenuItem>
						))}
						{canAddOrganization && (
							<DropdownMenuItem onClick={() => setAddOrganizationOpen(true)}>
								<OrganizationIcon />
								Add organization
							</DropdownMenuItem>
						)}
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<ThemeRow />
					<FestiveRow />
					<DropdownMenuSeparator />
					<DropdownMenuItem
						render={
							<a
								href={publicChangelogLink(version)}
								target="_blank"
								rel="noopener noreferrer"
							/>
						}
					>
						<LogsIcon />
						Changelog
						<span className="ml-auto font-mono text-caption text-muted-foreground">
							{version}
						</span>
						<GoToIcon className="text-muted-foreground" />
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => setLogoutOpen(true)}>
						<SignOutIcon />
						Log out
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<ConfirmDialog
				open={logoutOpen}
				onOpenChange={setLogoutOpen}
				title="Log out?"
				description="You can sign in again at any time."
				confirmLabel="Log out"
				onConfirm={() => signOutTo()}
			/>
			{canAddOrganization && addOrganizationOpen ? (
				<AddOrganization open onOpenChange={setAddOrganizationOpen} />
			) : null}
		</>
	);
}
