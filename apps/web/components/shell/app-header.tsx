"use client";

import type * as React from "react";
import {
	MenuIcon,
	SearchIcon,
	ShortcutsIcon,
	UpdateIcon,
} from "@/components/glyphs";
import { Logo } from "@/components/logo";
import { Kbd } from "@/components/ui/kbd";
import { useSidebar } from "@/components/ui/sidebar";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { useShortcutModifier } from "@/lib/dashboard/use-shortcut";
import { useOrganization } from "@/lib/organization";
import { usePathname } from "@/lib/router";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";
import {
	HeaderButton,
	headerControl,
	useAvailableUpdate,
} from "./header-controls";
import { HeaderGround, HeaderSeason } from "./header-scene";
import { HelpDrawer } from "./help-drawer";
import { Notifications } from "./notifications";
import { OrganizationSwitcher } from "./org-switcher";
import { type MenuAccount, UserMenu } from "./user-menu";

// On a phone the menus live in a sheet this button opens; from a tablet up
// they are always beside the page.
function MenuToggle() {
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	if (!isMobile) return null;
	return (
		<HeaderButton
			tooltip="Menu"
			aria-label="Open menu"
			aria-expanded={openMobile}
			onClick={() => setOpenMobile(!openMobile)}
		>
			<MenuIcon />
		</HeaderButton>
	);
}

/* The mark's size on the band: about half the band's height on a wide
   screen, a step smaller where the band is crowded. A header control sizes
   its icon, so the size is set the same way. */
const MARK =
	"[&_svg]:size-[22px] sm:[&_svg]:size-6 md:[&_svg]:size-[26px] lg:[&_svg]:size-7";

/* The mark alone (owner): the name is in the tab's title and on the sign-in
   page, and the band has better uses for the room. */
function Brand() {
	return (
		<Link
			href="/"
			aria-label="Panara Cloud, home"
			className={cn(headerControl, "size-10 text-header-foreground", MARK)}
		>
			<Logo theme="dark" variant="mark" />
		</Link>
	);
}

function SearchTrigger({
	onSearch,
	compact,
}: {
	onSearch: () => void;
	compact: boolean;
}) {
	const modifier = useShortcutModifier();
	const keys = modifier === "⌘" ? "Meta+K" : "Control+K";
	if (compact) {
		return (
			<HeaderButton
				tooltip="Search"
				aria-label="Search"
				aria-keyshortcuts={keys}
				onClick={onSearch}
			>
				<SearchIcon />
			</HeaderButton>
		);
	}
	return (
		<button
			type="button"
			aria-keyshortcuts={keys}
			onClick={onSearch}
			className="flex h-9 min-w-0 items-center gap-2 rounded-xl border border-header-field-border bg-header-field pr-1.5 pl-3.5 text-header-muted text-sm outline-hidden transition-colors hover:bg-header-field-hover hover:text-header-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring [&_svg]:size-4 [&_svg]:shrink-0"
		>
			<SearchIcon />
			<span className="min-w-0 flex-1 truncate text-left">
				Search or run a command
			</span>
			<Kbd className="ml-2 rounded-md border-header-border border-b-header-border bg-transparent bg-none px-1.5 text-header-muted">
				<span>{modifier}</span>
				<span>K</span>
			</Kbd>
		</button>
	);
}

// Only while a newer release is available: a link to the page that
// installs it. The running version is in the account menu's Changelog.
function UpdateLink() {
	const latest = useAvailableUpdate();
	const pathname = usePathname();
	if (!latest) return null;
	const current = pathname === "/whats-new";
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Link
						href="/whats-new"
						aria-label={`Update available · ${latest}`}
						aria-current={current ? "page" : undefined}
						className={cn(
							headerControl,
							"h-8 gap-2 border border-header-border bg-header-field px-2.5 text-[13px] text-header-foreground [&_svg]:size-4",
						)}
					/>
				}
			>
				<UpdateIcon className="text-header-muted" />
				<span className="max-lg:hidden">Update available</span>
				<span className="font-mono text-header-muted text-xs">{latest}</span>
			</TooltipTrigger>
			<TooltipContent side="bottom">Install {latest}</TooltipContent>
		</Tooltip>
	);
}

/** The band itself, also drawn by the loading screen so the page doesn't
    jump when the shell arrives. */
export function HeaderBand({
	className,
	children,
}: {
	className?: string;
	children?: React.ReactNode;
}) {
	return (
		<header
			className={cn(
				"app-header flex items-center gap-2 px-2 md:gap-3 md:pr-3",
				className,
			)}
		>
			<HeaderSeason />
			{children}
		</header>
	);
}

/** The band's contents with nothing to press, for the loading screen. */
export function HeaderBandPlaceholder() {
	return (
		<HeaderBand>
			<div className="flex items-center gap-1">
				<span className="size-9 shrink-0 md:hidden" />
				<span className={cn("flex size-10 items-center justify-center", MARK)}>
					<Logo theme="dark" variant="mark" />
				</span>
			</div>
		</HeaderBand>
	);
}

/** The band across the top of the dashboard: sidebar toggle, brand and
    organization at the start; at the end search, as wide as its words, then
    the update, invitations, shortcuts and the account. Between the two is
    the band's one empty stretch, where a festival's scene plays. Below
    1024px search is a button, which leaves that stretch its room; on a
    phone the band keeps the menu, the mark, search and the account, and
    the rest moves into the account menu. */

export function AppHeader({
	account,
	onSearch,
	onShortcuts,
}: {
	account: MenuAccount;
	onSearch: () => void;
	onShortcuts: () => void;
}) {
	const { isMobile } = useSidebar();
	const { organizations } = useOrganization();
	return (
		<HeaderBand>
			<a
				href="#content"
				className="absolute top-2.5 left-2 z-10 -translate-y-[200%] rounded-lg border border-header-border bg-header px-3 py-2 font-medium text-header-foreground text-sm outline-hidden focus-visible:translate-y-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
			>
				Skip to content
			</a>
			<div className="flex min-w-fit flex-1 basis-0 items-center gap-1">
				<MenuToggle />
				<Brand />
				{organizations.length > 1 && !isMobile ? (
					<>
						<span
							aria-hidden
							className="mx-0.5 h-5 w-px shrink-0 rotate-[20deg] bg-header-border"
						/>
						<OrganizationSwitcher placement="header" />
					</>
				) : null}
				<HeaderGround />
			</div>
			{isMobile ? null : (
				<div className="hidden min-w-40 flex-[0_1_auto] lg:mr-1 lg:flex">
					<SearchTrigger onSearch={onSearch} compact={false} />
				</div>
			)}
			<div className="flex min-w-fit shrink-0 items-center justify-end gap-1">
				{isMobile ? (
					<SearchTrigger onSearch={onSearch} compact />
				) : (
					<>
						<span className="contents lg:hidden">
							<SearchTrigger onSearch={onSearch} compact />
						</span>
						<UpdateLink />
						<Notifications />
						<HeaderButton
							onClick={onShortcuts}
							aria-keyshortcuts="Shift+/"
							aria-label="Keyboard shortcuts"
							tooltip={
								<>
									Keyboard shortcuts <Kbd>?</Kbd>
								</>
							}
						>
							<ShortcutsIcon />
						</HeaderButton>
					</>
				)}
				<HelpDrawer />
				<UserMenu
					account={account}
					compact={isMobile}
					onShortcuts={onShortcuts}
				/>
			</div>
		</HeaderBand>
	);
}
