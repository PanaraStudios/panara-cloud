"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { ActionFeedback, useAction } from "@/components/account/shared";
import { AuthPageFrame } from "@/components/auth/page-frame";
import { TextField } from "@/components/auth/ui";
import { SearchCommand } from "@/components/dashboard/search-command";
import { CancelOutcomes } from "@/components/shared/use-cancel-job";
import {
	AppHeader,
	HeaderBandPlaceholder,
} from "@/components/shell/app-header";
import {
	ContextBreadcrumb,
	hasBreadcrumb,
} from "@/components/shell/breadcrumbs";
import { createOrganization } from "@/components/shell/create-organization";
import {
	type PendingInvitation,
	usePendingInvitations,
} from "@/components/shell/invitations-bell";
import { useSectionMenu } from "@/components/shell/section-menu";
import { ShellNav } from "@/components/shell/shell-nav";
import { ShortcutsDialog } from "@/components/shell/shortcuts-dialog";
import type { MenuAccount } from "@/components/shell/user-menu";
import { SignOutButton } from "@/components/sign-out-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { Loader } from "@/components/ui/loader";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { authClient, authResult } from "@/lib/auth/client";
import {
	ACCOUNT_SHORTCUT,
	SERVER_SHORTCUTS,
	SERVICE_SHORTCUTS,
} from "@/lib/dashboard/shortcuts";
import {
	isVisible,
	ShortcutProvider,
	useShortcut,
} from "@/lib/dashboard/use-shortcut";
import { navLevel, orgNav, serverUrl, serviceUrl } from "@/lib/navigation";
import { OrganizationProvider, useOrganizations } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { usePathname, useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";

function PendingInvitationRow({
	invitation,
	onDeclined,
}: {
	invitation: PendingInvitation;
	onDeclined: (id: string) => void;
}) {
	const action = useAction();
	const name = invitation.organizationName ?? "An organization";
	return (
		<li className="flex flex-col gap-2 p-3">
			<div className="flex items-center gap-3">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted font-medium text-muted-foreground text-xs">
					{name.charAt(0).toUpperCase()}
				</span>
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="truncate font-medium text-sm">{name}</span>
					<span className="text-muted-foreground text-xs capitalize">
						{invitation.role}
					</span>
				</div>
				<Button
					size="sm"
					variant="ghost"
					disabled={action.pending}
					onClick={() =>
						void action.run(async () => {
							await authResult(
								authClient.organization.rejectInvitation({
									invitationId: invitation.id,
								}),
							);
							onDeclined(invitation.id);
							return undefined;
						})
					}
				>
					Decline
				</Button>
				<Button
					size="sm"
					disabled={action.pending}
					onClick={() =>
						void action.run(async () => {
							await authResult(
								authClient.organization.acceptInvitation({
									invitationId: invitation.id,
								}),
							);
							await authResult(
								authClient.organization.setActive({
									organizationId: invitation.organizationId,
								}),
							);
							return undefined;
						})
					}
				>
					{action.pending ? "Joining…" : "Accept"}
				</Button>
			</div>
			<ActionFeedback error={action.error} />
		</li>
	);
}

function CreateOrganizationForm({ secondary }: { secondary: boolean }) {
	const action = useAction();
	return (
		<form
			method="post"
			className="flex flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				const name = new FormData(event.currentTarget).get("name");
				void action.run(async () => {
					await createOrganization(String(name ?? ""));
					return undefined;
				});
			}}
		>
			<FieldGroup>
				<TextField
					label="Organization name"
					name="name"
					placeholder="Acme Inc."
					autoComplete="organization"
					required
				/>
			</FieldGroup>
			<ActionFeedback error={action.error} />
			<Button
				type="submit"
				size="lg"
				variant={secondary ? "outline" : "default"}
				disabled={action.pending}
			>
				{action.pending ? "Creating…" : "Create organization"}
			</Button>
		</form>
	);
}

// Shown to a signed-in account that belongs to no organization yet: accept
// an invitation (the usual case after signing up from one), wait for one, or,
// for the instance admin, create an organization.
function NoOrganization() {
	const allInvitations = usePendingInvitations(10_000);
	const [declined, setDeclined] = useState<string[]>([]);
	const invitations = allInvitations.filter(
		(invitation) => !declined.includes(invitation.id),
	);
	const { isAuthenticated } = useConvexAuth();
	const security = useQuery(
		api.account.security,
		isAuthenticated ? {} : "skip",
	);
	const instanceAdmin = security?.instanceAdmin === true;
	const session = authClient.useSession();
	const email = session.data?.user.email;
	const invited = invitations.length > 0;
	// Until the account's role is known, "ask an admin to invite you" would be
	// wrong for the administrator, so keep the loading shell.
	if (security === undefined && !invited) return <ShellSkeleton band={false} />;
	return (
		<AuthPageFrame>
			<div className="flex flex-col gap-6">
				<div className="flex flex-col gap-2">
					<h1 className="font-semibold text-2xl">
						{instanceAdmin && !invited
							? "Create your organization"
							: "You're not in a team yet"}
					</h1>
					<p className="text-muted-foreground text-sm">
						{invited
							? "Your account is ready, but nobody has given it access. Accept an invitation below to get started."
							: instanceAdmin
								? "Projects, servers and members belong to an organization. You can add more later."
								: "Your account is ready, but nobody has given it access yet."}
					</p>
				</div>
				{invited ? (
					<div className="flex flex-col gap-2">
						<h2 className="font-medium text-xs">
							Pending invitations · {invitations.length}
						</h2>
						<ul
							aria-label="Pending invitations"
							className="flex flex-col divide-y rounded-lg border bg-card"
						>
							{invitations.map((invitation) => (
								<PendingInvitationRow
									key={invitation.id}
									invitation={invitation}
									onDeclined={(id) => setDeclined((ids) => [...ids, id])}
								/>
							))}
						</ul>
					</div>
				) : !instanceAdmin ? (
					<div className="flex flex-col gap-2">
						<p className="flex items-center gap-2.5 font-medium text-sm">
							<span className="size-2 rounded-full bg-muted-foreground/60" />
							Waiting for an invitation
						</p>
						<p className="text-muted-foreground text-sm">
							Ask an admin to invite {email ?? "your email address"}. This page
							updates by itself when the invitation arrives, no refresh needed.
						</p>
					</div>
				) : null}
				{instanceAdmin && (
					<div className="flex flex-col gap-4">
						{invited && (
							<h2 className="font-medium text-sm">
								Or create your own organization
							</h2>
						)}
						<CreateOrganizationForm secondary={invited} />
					</div>
				)}
				<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t pt-4 text-sm">
					<span className="max-w-full truncate text-muted-foreground">
						Signed in as {email}
					</span>
					<div className="flex items-center gap-1">
						<Link
							href="/account/profile"
							className={buttonVariants({ variant: "ghost", size: "sm" })}
						>
							Account
						</Link>
						<SignOutButton />
					</div>
				</div>
			</div>
		</AuthPageFrame>
	);
}

// Longer than a healthy sign-in handshake. Now and then the session loads
// but the Convex connection never opens; the skeleton then says so instead
// of pulsing forever.
const SLOW_START_MS = 8_000;

/** The loading screen. It draws the dashboard's empty header band, so the
    page doesn't jump when the shell arrives; `band={false}` where what
    follows is a sign-in style page without one. */
export function ShellSkeleton({ band = true }: { band?: boolean }) {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
		return () => clearTimeout(timer);
	}, []);
	return (
		<div
			className={cn(
				"relative flex min-h-svh flex-col items-center justify-center bg-background",
				band && "app-canvas pt-(--header-height)",
			)}
			aria-busy="true"
		>
			{band ? <HeaderBandPlaceholder /> : null}
			<div role="status">
				<Loader size="lg" />
				<span className="sr-only">Loading Panara Cloud</span>
			</div>
			{slow ? (
				<p className="absolute top-[calc(50%+6rem)] flex flex-wrap items-center justify-center gap-x-3 gap-y-2 px-6 text-center text-muted-foreground text-sm">
					Still connecting to the panel. If this doesn't clear, reload the page.
					<Button
						variant="outline"
						size="sm"
						onClick={() => window.location.reload()}
					>
						Reload
					</Button>
				</p>
			) : null}
		</div>
	);
}

function NavigationShortcut({
	href,
	letter,
}: {
	href: string;
	letter: string;
}) {
	const router = useRouter();
	useShortcut(`g ${letter}`, () => router.push(href));
	return null;
}

// opensend's "G then letter" navigation, for the pages this account can see;
// inside a service or a server the letters open its sections, those its
// second sidebar lists (a database has no deployments, a server that isn't
// set up has no containers).
function NavigationShortcuts() {
	const permissions = usePermissions();
	const level = navLevel(usePathname());
	const menu = useSectionMenu();
	const rows = new Set(
		menu?.groups.flatMap((group) =>
			group.items.flatMap((item) => [
				item.href,
				...(item.children ?? []).map((child) => child.href),
			]),
		) ?? [],
	);
	const sections =
		level.level === "service"
			? SERVICE_SHORTCUTS.map(
					([letter, , section]) =>
						[letter, serviceUrl(level, section)] as const,
				)
			: level.level === "server"
				? SERVER_SHORTCUTS.map(
						([letter, , section]) =>
							[letter, serverUrl(level.serverId, section)] as const,
					)
				: [];
	return (
		<>
			{orgNav
				.filter((item) => item.shortcut)
				.filter((item) => !item.enabled || item.enabled(permissions))
				.map((item) => (
					<NavigationShortcut
						key={item.url}
						href={item.url}
						letter={item.shortcut ?? ""}
					/>
				))}
			<NavigationShortcut href="/account/profile" letter={ACCOUNT_SHORTCUT} />
			{sections
				.filter(([, href]) => rows.has(href))
				.map(([letter, href]) => (
					<NavigationShortcut key={letter} href={href} letter={letter} />
				))}
		</>
	);
}

// "/" focuses the page's search or filter box, like opensend's lists.
function useSearchShortcut() {
	useShortcut("/", () => {
		const input = Array.from(
			document.querySelectorAll<HTMLInputElement>(
				'main input[type="search"], main input[placeholder^="Search"], main input[placeholder^="Filter"]',
			),
		).find((element) => element.getClientRects().length > 0);
		if (!input) return false;
		input.focus();
	});
}

// J and K walk the rows of the page's table, Enter opens the marked row and
// X ticks its checkbox.
function useListShortcuts() {
	const marked = () =>
		document.querySelector<HTMLElement>(
			'main tbody tr[data-keyboard-highlight="true"]',
		);
	const move = (by: 1 | -1) => {
		const rows = Array.from(
			document.querySelectorAll<HTMLElement>("main tbody tr"),
		).filter(isVisible);
		if (rows.length === 0) return false;
		const current = marked();
		const index = current ? rows.indexOf(current) : -1;
		const next =
			rows[
				index === -1
					? by === 1
						? 0
						: rows.length - 1
					: Math.min(rows.length - 1, Math.max(0, index + by))
			];
		current?.removeAttribute("data-keyboard-highlight");
		next?.setAttribute("data-keyboard-highlight", "true");
		next?.scrollIntoView({ block: "nearest" });
	};
	useShortcut("j", () => move(1));
	useShortcut("k", () => move(-1));
	useShortcut("Enter", (event) => {
		// Enter on a focused button or link keeps its own meaning.
		if (
			event.target instanceof Element &&
			event.target.closest("a, button, [role=button], [tabindex]")
		)
			return false;
		const row = marked();
		const link = row?.querySelector<HTMLElement>("a[href]");
		if (!row || !link || !isVisible(row)) return false;
		link.click();
	});
	useShortcut("x", () => {
		const row = marked();
		const box = row?.querySelector<HTMLElement>('[role="checkbox"]');
		if (!row || !box || !isVisible(row)) return false;
		box.click();
	});
}

// ⌘S presses the Save button of the form being typed in, else the one Save
// on the page. With nothing to save yet (the button is disabled) it does
// nothing rather than open the browser's "Save page as"; a page without a
// Save button leaves ⌘S to the browser.
function useSaveShortcut() {
	useShortcut(
		"mod+s",
		(event) => {
			const from = event.target instanceof Element ? event.target : null;
			const form = from?.closest("form");
			const scope =
				form ??
				from?.closest('[role="dialog"]') ??
				document.querySelector("main");
			const buttons = Array.from(
				scope?.querySelectorAll<HTMLButtonElement>("button") ?? [],
			).filter(
				(candidate) =>
					isVisible(candidate) &&
					(/^save\b/i.test(candidate.textContent?.trim() ?? "") ||
						// Inside the form being typed in, its submit button
						// ("Create", "Add domain") counts too.
						(form !== null &&
							form !== undefined &&
							candidate.type === "submit" &&
							candidate.form === form)),
			);
			if (buttons.length === 0) return false;
			const button = buttons.find(
				(candidate) =>
					!candidate.disabled &&
					candidate.getAttribute("aria-disabled") !== "true",
			);
			button?.click();
		},
		{ anywhere: true },
	);
}

// The line above a page under a project, a service or a server: its
// breadcrumb. Top-level pages have none.
function TrailRow() {
	const trail = hasBreadcrumb(usePathname());
	if (!trail) return null;
	return (
		<div className="-mb-2 flex min-h-5 items-center">
			<ContextBreadcrumb className="flex-1" />
		</div>
	);
}

// opensend's DashboardChrome (components/dashboard/shell.tsx).
function DashboardChrome({
	account,
	children,
}: {
	account: MenuAccount;
	children: React.ReactNode;
}) {
	const [searchOpen, setSearchOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	useShortcut("mod+k", () => setSearchOpen(true));
	useShortcut("?", () => setShortcutsOpen(true));
	useSearchShortcut();
	useListShortcuts();
	useSaveShortcut();

	return (
		<div className="app-canvas hatch min-h-svh">
			<SidebarProvider className="px-(--frame-gap) pt-(--header-height) pb-(--frame-gap)">
				<NavigationShortcuts />
				<ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
				<CancelOutcomes />
				<AppHeader
					account={account}
					onSearch={() => setSearchOpen(true)}
					onShortcuts={() => setShortcutsOpen(true)}
				/>
				<ShellNav />
				<SidebarInset
					id="content"
					tabIndex={-1}
					className="min-w-0 bg-background outline-none"
				>
					<div className="flex min-h-0 w-full flex-1 flex-col gap-6 px-6 pt-6 pb-8 md:px-8">
						<TrailRow />
						{children}
					</div>
				</SidebarInset>
				<SearchCommand
					open={searchOpen}
					onOpenChange={setSearchOpen}
					onShortcuts={() => setShortcutsOpen(true)}
				/>
			</SidebarProvider>
		</div>
	);
}

export function AppShell({
	account,
	children,
}: {
	account: MenuAccount;
	children: React.ReactNode;
}) {
	const organizations = useOrganizations();
	if (organizations === undefined) return <ShellSkeleton />;
	if (organizations.length === 0) return <NoOrganization />;
	return (
		<OrganizationProvider organizations={organizations}>
			<ShortcutProvider>
				<DashboardChrome account={account}>{children}</DashboardChrome>
			</ShortcutProvider>
		</OrganizationProvider>
	);
}
