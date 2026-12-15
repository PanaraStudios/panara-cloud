"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeftIcon } from "@/components/glyphs";
import { BrandMark } from "@/components/logo";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";
import {
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@/components/ui/sidebar";
import { useOrganization } from "@/lib/organization";
import { usePathname } from "@/lib/router";
import Link from "@/lib/router/link";
import { hasSectionMenu } from "@/lib/section-nav";
import { cn } from "@/lib/utils";
import { MainMenu } from "./main-menu";
import { OrganizationSwitcher } from "./org-switcher";
import {
	SectionNav,
	SectionNavSkeleton,
	SectionShortcuts,
	useSectionMenu,
} from "./section-menu";

// The shell's navigation under the header band (docs/design.md,
// "Structure"). From a tablet up: the main menu in full where the page has
// no menu of its own; beside one, the main menu is a rail of icons that
// opens over the second sidebar on hover or focus, and the area's menu is
// that second sidebar. On a phone both live in the sheet the band's menu
// button opens.

// Long enough that brushing past the rail doesn't open it.
const OPEN_DELAY = 120;
const CLOSE_DELAY = 200;

const surface = "bg-sidebar border-r border-sidebar-border";
// Going into or out of an area, the sidebars and the page move together.
const slide =
	"duration-300 ease-(--ease-smooth-out) motion-reduce:transition-none";

/** The main menu from a tablet up: in full, or beside a second sidebar a
    rail of icons that opens over it while the pointer or focus is in it. */
function DesktopMenu({ rail }: { rail: boolean }) {
	const pathname = usePathname();
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const open = rail && (hovered || focused);
	const later = (next: boolean, delay: number) => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setHovered(next), delay);
	};
	useEffect(() => () => clearTimeout(timer.current), []);
	// A page opened from the keyboard takes the menu's place.
	useEffect(() => setFocused(false), [pathname]);
	// Entering an area the rail starts closed, even under the pointer: the
	// area's own menu is what was asked for.
	useEffect(() => {
		if (rail) return;
		clearTimeout(timer.current);
		setHovered(false);
	}, [rail]);

	return (
		<>
			<nav
				aria-label="Main"
				data-open={open || undefined}
				className={cn(
					surface,
					"absolute inset-y-0 left-0 z-10 flex flex-col overflow-hidden transition-[width,box-shadow] duration-180 ease-(--ease-smooth-out) motion-reduce:transition-none",
					rail ? (open ? "w-56" : "w-16") : "w-64",
					open && "shadow-[12px_0_28px_-18px_rgb(11_11_13/0.5)]",
				)}
				onPointerEnter={(event) => {
					if (rail && event.pointerType === "mouse") later(true, OPEN_DELAY);
				}}
				onPointerLeave={(event) => {
					if (event.pointerType === "mouse") later(false, CLOSE_DELAY);
				}}
				onFocus={(event) => {
					if (event.target.matches(":focus-visible")) setFocused(true);
				}}
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget as Node)) {
						setFocused(false);
					}
				}}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || !open) return;
					event.stopPropagation();
					clearTimeout(timer.current);
					setHovered(false);
					setFocused(false);
				}}
			>
				<div className={cn("flex h-full flex-col", rail ? "w-56" : "w-64")}>
					<MainMenu compact={rail && !open} />
				</div>
			</nav>
			{/* Open, the rail stops short of the second sidebar's far edge and
			    dims what is left of it: it is over the page only for now. */}
			<span
				aria-hidden
				data-open={open || undefined}
				className="rail-scrim pointer-events-none absolute inset-y-0 left-56 w-56 opacity-0 transition-opacity duration-180 ease-(--ease-smooth-out) data-open:opacity-100 motion-reduce:transition-none"
			/>
		</>
	);
}

/** The area's menu. Outside an area it waits behind the main menu, so
    going in it slides out from under the menu as that closes to a rail. */
function SectionSidebar({ shown }: { shown: boolean }) {
	const spec = useSectionMenu();
	return (
		<div
			aria-hidden={!shown || undefined}
			className={cn(
				surface,
				slide,
				"absolute inset-y-0 left-16 flex w-56 flex-col transition-transform",
				!shown && "-translate-x-8",
			)}
		>
			{shown ? (
				spec ? (
					<SectionNav spec={spec} />
				) : (
					<SectionNavSkeleton />
				)
			) : null}
		</div>
	);
}

// The sheet covers the band, so it starts with the brand or the
// organization switcher to say where it leads.
function SheetHead() {
	const { organizations } = useOrganization();
	return (
		<SidebarHeader className="pr-12">
			<SidebarMenu>
				<SidebarMenuItem>
					{organizations.length > 1 ? (
						<OrganizationSwitcher />
					) : (
						<SidebarMenuButton
							size="lg"
							className="h-10 text-foreground"
							render={<Link href="/" />}
						>
							<BrandMark />
							<span className="truncate font-semibold tracking-tight">
								Panara Cloud
							</span>
						</SidebarMenuButton>
					)}
				</SidebarMenuItem>
			</SidebarMenu>
		</SidebarHeader>
	);
}

/** A row that swaps the sheet between the area's menu and the main one. */
function SwapRow({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			className="mb-1 flex h-10 w-full min-w-0 items-center gap-2 rounded-xl px-2 text-left text-muted-foreground text-sm outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 [&_svg]:size-4 [&_svg]:shrink-0"
			onClick={onClick}
		>
			<ChevronLeftIcon />
			<span className="min-w-0 flex-1 truncate">{label}</span>
		</button>
	);
}

function PhoneMenu({ sectioned }: { sectioned: boolean }) {
	const pathname = usePathname();
	const { openMobile, setOpenMobile } = useSidebar();
	const spec = useSectionMenu();
	const [view, setView] = useState<"section" | "main">("section");
	// Each time it opens, it opens on the area's own menu.
	const [wasOpen, setWasOpen] = useState(openMobile);
	if (wasOpen !== openMobile) {
		setWasOpen(openMobile);
		if (openMobile) setView("section");
	}
	// A page opened from the sheet takes its place.
	useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
	const section = sectioned && view === "section";
	return (
		<Sheet open={openMobile} onOpenChange={setOpenMobile}>
			<SheetContent
				side="left"
				className="w-72 max-w-[85vw] gap-0 bg-sidebar p-0 text-sidebar-foreground"
			>
				<SheetHeader className="sr-only">
					<SheetTitle>Menu</SheetTitle>
					<SheetDescription>
						{section ? "This page's sections" : "Where to go in Panara Cloud"}
					</SheetDescription>
				</SheetHeader>
				<SheetHead />
				{section ? (
					spec ? (
						<SectionNav
							spec={spec}
							before={
								<SwapRow label="Main menu" onClick={() => setView("main")} />
							}
						/>
					) : (
						<SectionNavSkeleton />
					)
				) : (
					<nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
						<MainMenu
							before={
								sectioned && spec ? (
									<SwapRow
										label={spec.label}
										onClick={() => setView("section")}
									/>
								) : null
							}
						/>
					</nav>
				)}
			</SheetContent>
		</Sheet>
	);
}

export function ShellNav() {
	const pathname = usePathname();
	const { isMobile } = useSidebar();
	const sectioned = hasSectionMenu(pathname);
	return (
		<>
			<SectionShortcuts />
			{isMobile ? (
				<PhoneMenu sectioned={sectioned} />
			) : (
				<>
					{/* Holds the room the fixed sidebars take beside the page. */}
					<div
						aria-hidden
						className={cn(
							slide,
							"shrink-0 transition-[width]",
							sectioned ? "w-72" : "w-64",
						)}
					/>
					<div className="fixed top-(--header-height) bottom-(--frame-gap) left-(--frame-gap) z-20">
						<SectionSidebar shown={sectioned} />
						<DesktopMenu rail={sectioned} />
					</div>
				</>
			)}
		</>
	);
}
