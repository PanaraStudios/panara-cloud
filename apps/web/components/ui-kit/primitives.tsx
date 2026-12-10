"use client";

/* Page-level building blocks from opensend.cc's dashboard
   (components/dashboard/primitives.tsx), for the redesigned Panara Cloud
   pages. Only the product-neutral ones are here; opensend's email, channel
   and pagination helpers stay in opensend. The dashboard screens use
   PageHeader/SectionHeader for their page chrome. */

import * as React from "react";
import { toast } from "sonner";
import {
	ArrowLeftIcon,
	CheckIcon,
	CloseIcon,
	CopyIcon,
	type IconType,
	LockIcon,
	MoreIcon,
} from "@/components/glyphs";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import {
	Field,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
	Table,
	TableBody,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { actionIcon } from "@/lib/action-icons";
import { errorMessage } from "@/lib/auth/errors";
import {
	ShortcutAction,
	useConfirmShortcut,
	useShortcut,
	useShortcutModifier,
} from "@/lib/dashboard/use-shortcut";
import { useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";

/** Status tones a badge, a dot or a chart stroke can take. */
export type BadgeTone =
	| "success"
	| "destructive"
	| "warning"
	| "info"
	| "secondary"
	| "outline";

function sentenceCase(value: string) {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

/* ------------------------------------------------------------------ layout */

/* A dashboard screen can be a page of its own or sit under the header and
   tabs of a service, a server, a project or the account. Inside `NestedPage`
   its PageHeader renders as a section heading, so a page keeps one h1. */
const NestedPageContext = React.createContext(false);

export function NestedPage({ children }: { children: React.ReactNode }) {
	return <NestedPageContext value={true}>{children}</NestedPageContext>;
}

export function PageHeader({
	title,
	description,
	actionsRef,
	children,
}: {
	title: string;
	description?: React.ReactNode;
	/** For a header that outlives its pages (a layout's): the element the
	    open page fills with its buttons through a portal. */
	actionsRef?: React.Ref<HTMLDivElement>;
	children?: React.ReactNode;
}) {
	const nested = React.useContext(NestedPageContext);
	if (nested) return <SectionHeader {...{ title, description, children }} />;
	return (
		// From a tablet up the title and the buttons share the first row and
		// the line runs under both, so a narrow page doesn't fold it early.
		<div className="flex flex-col gap-4 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4 sm:gap-y-0">
			<div className="min-w-0 space-y-1 sm:contents">
				<h1 className="text-h3 text-foreground sm:col-start-1 sm:row-start-1 sm:self-center">
					{title}
				</h1>
				{description ? (
					<p className="max-w-2xl text-small text-muted-foreground sm:col-span-2 sm:row-start-2">
						{description}
					</p>
				) : null}
			</div>
			{actionsRef ? (
				<div
					ref={actionsRef}
					className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden sm:col-start-2 sm:row-start-1 sm:justify-end"
				/>
			) : children ? (
				<div className="flex shrink-0 flex-wrap items-center gap-2 sm:col-start-2 sm:row-start-1 sm:justify-end">
					<ShortcutAction value="create">{children}</ShortcutAction>
				</div>
			) : null}
		</div>
	);
}

/** A titled section under the page header: h2, muted line, actions. */
export function SectionHeader({
	title,
	icon: Icon,
	description,
	children,
}: {
	title: string;
	/** A small glyph before the title, as on `Section`. */
	icon?: IconType;
	description?: React.ReactNode;
	children?: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
			<div className="min-w-0 space-y-1 sm:max-w-[60%] sm:shrink-0">
				<h2 className="flex items-center gap-2 font-semibold text-base">
					{Icon ? (
						<Icon className="size-4 shrink-0 text-muted-foreground" />
					) : null}
					{title}
				</h2>
				{description ? (
					<p className="max-w-2xl text-small text-muted-foreground">
						{description}
					</p>
				) : null}
			</div>
			{children ? (
				<div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
					{children}
				</div>
			) : null}
		</div>
	);
}

/** A page section whose rows hang off one hairline: title (with a muted
    hint), an action on the right, then the content. Use it for every block
    on an overview page, so sections line up the same way everywhere. */
export function Section({
	title,
	icon: Icon,
	hint,
	actions,
	className,
	children,
}: {
	title: string;
	/** A small glyph before the title, to recognise the section at a glance. */
	icon?: IconType;
	hint?: React.ReactNode;
	actions?: React.ReactNode;
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<section
			className={cn("@container/section flex min-w-0 flex-col", className)}
		>
			{/* Laid out by the section's own width: beside the sidebars a column
			    is narrower than the window suggests. Until the hint shows, the
			    title keeps its width and the actions move under it rather
			    than over it. */}
			<div className="flex min-h-10 flex-wrap items-center gap-2 border-border border-b pb-2">
				<h2 className="flex min-w-max flex-1 items-center gap-2 font-semibold text-[15px] @xl/section:min-w-0">
					{Icon ? (
						<Icon className="size-4 shrink-0 text-muted-foreground" />
					) : null}
					<span className="shrink-0">{title}</span>
					{/* The hint is extra: where the row is narrow it gives way
					    instead of being cut after a few letters. */}
					{hint ? (
						<span className="hidden min-w-0 truncate font-normal text-muted-foreground text-sm @xl/section:inline">
							{hint}
						</span>
					) : null}
				</h2>
				{/* One group, so on a phone the controls move under the title
				    together instead of one by one. */}
				{actions ? (
					<div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
						{actions}
					</div>
				) : null}
			</div>
			{children}
		</section>
	);
}

/** The strip of key facts under a detail header: one hairline box, cells
    split by hairlines, two per row on small screens. */
export function StatStrip({
	className,
	children,
}: {
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<div
			className={cn(
				"grid grid-cols-2 overflow-hidden rounded-xl bg-card border border-border lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none [&>*]:border-border max-lg:[&>*:nth-child(even)]:border-l max-lg:[&>*:last-child:nth-child(odd)]:col-span-2 max-lg:[&>*:nth-child(n+3)]:border-t lg:[&>*+*]:border-l",
				className,
			)}
		>
			{children}
		</div>
	);
}

/** One fact in a `StatStrip`: a muted label over its value. `big` is for a
    number that is the point of the cell (CPU 12%). */
export function StatCell({
	label,
	big = false,
	footer,
	className,
	children,
}: {
	label: string;
	big?: boolean;
	/** A meter or a note under the value. */
	footer?: React.ReactNode;
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<div className={cn("flex min-w-0 flex-col gap-1 px-4 py-3", className)}>
			<span className="truncate text-caption text-muted-foreground">
				{label}
			</span>
			<span
				className={cn(
					"flex min-w-0 items-baseline gap-1.5",
					big
						? "font-semibold text-xl tabular-nums"
						: "truncate font-medium text-sm",
				)}
			>
				{children}
			</span>
			{footer}
		</div>
	);
}

/** The way back from a page to the one it was opened from: one quiet link
    above the title. A page has at most one. Escape takes it too, except on
    a form, where a stray key would drop what was typed. */
export function BackLink({
	href,
	label,
	onEscape = true,
	className,
}: {
	href: string;
	label: string;
	onEscape?: boolean;
	className?: string;
}) {
	const router = useRouter();
	useShortcut("Escape", () => router.push(href), { enabled: onEscape });
	return (
		<Button
			aria-keyshortcuts={onEscape ? "Escape" : undefined}
			variant="ghost"
			size="sm"
			nativeButton={false}
			autoIcon={false}
			className={cn("-ml-2 w-fit text-muted-foreground", className)}
			render={<Link href={href} />}
		>
			<ArrowLeftIcon data-icon="inline-start" />
			{label}
		</Button>
	);
}

export function DetailHeader({
	backHref,
	backLabel,
	title,
	icon: Icon,
	description,
	badge,
	actions,
}: {
	/** Where the page was opened from. A page that is a row of the second
	    sidebar has none: the sidebar is its way around. */
	backHref?: string;
	backLabel?: string;
	title: string;
	icon?: IconType;
	description?: string;
	badge?: React.ReactNode;
	actions?: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-4">
			{backHref && backLabel ? (
				<BackLink href={backHref} label={backLabel} />
			) : null}
			<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="flex min-w-0 items-center gap-3">
					{Icon ? (
						<span className="icon-tile">
							<Icon />
						</span>
					) : null}
					<div className="flex min-w-0 flex-col gap-1">
						<h1 className="text-foreground break-all text-h3">{title}</h1>
						{badge}
						{description ? (
							<p className="text-sm text-muted-foreground">{description}</p>
						) : null}
					</div>
				</div>
				{actions ? (
					<div className="flex shrink-0 flex-wrap items-center gap-2">
						<ShortcutAction value="create">{actions}</ShortcutAction>
					</div>
				) : null}
			</div>
		</div>
	);
}

/* ----------------------------------------------------------------- tables */

/** Disable the frame when a table lives inside an existing panel or card. */
export function ResourceTable({
	children,
	headers,
	className,
	framed = true,
}: {
	headers: React.ReactNode;
	children: React.ReactNode;
	className?: string;
	framed?: boolean;
}) {
	return (
		<div
			className={cn(
				"motion-safe:fade-in-0 motion-safe:animate-in motion-safe:duration-200",
				framed && "frame",
				className,
			)}
		>
			<div className={cn(framed && "panel", "overflow-hidden p-0")}>
				<Table>
					<TableHeader>
						<TableRow>{headers}</TableRow>
					</TableHeader>
					<TableBody>{children}</TableBody>
				</Table>
			</div>
		</div>
	);
}

export function Th({
	children,
	className,
}: {
	children?: React.ReactNode;
	className?: string;
}) {
	return <TableHead className={className}>{children}</TableHead>;
}

/** Trails `value` by `delay`, so a controlled input can keep every keystroke
    while the query behind it only sees the pauses. */
export function useDebouncedValue<T>(value: T, delay = 250) {
	const [settled, setSettled] = React.useState(value);
	React.useEffect(() => {
		const timer = setTimeout(() => setSettled(value), delay);
		return () => clearTimeout(timer);
	}, [value, delay]);
	return settled;
}

export function useListSearch() {
	const [query, setQuery] = React.useState("");
	const search = useDebouncedValue(query);
	return { query, setQuery, search };
}

/* ------------------------------------------------------------ empty states */

export function EmptyState({
	icon: Icon,
	title,
	description,
	size = "default",
	wide = false,
	children,
}: {
	icon: IconType;
	title: string;
	description: React.ReactNode;
	/** `sm` sits inside another panel, so it drops the frame. */
	size?: "default" | "sm";
	/** Room for two sentences and a short list under them. */
	wide?: boolean;
	children?: React.ReactNode;
}) {
	const width = wide ? "max-w-xl" : undefined;
	const body = (
		<Empty
			className={
				size === "sm"
					? "min-h-40 py-8"
					: "min-h-48 rounded-xl border border-border border-dashed py-10"
			}
		>
			<EmptyHeader className={width}>
				<EmptyMedia variant="icon" className="icon-tile border-0 shadow-none">
					<Icon className="size-4" />
				</EmptyMedia>
				<EmptyTitle role="heading" aria-level={size === "sm" ? 3 : 2}>
					{title}
				</EmptyTitle>
				<EmptyDescription>{description}</EmptyDescription>
			</EmptyHeader>
			{children ? (
				<EmptyContent className={width}>
					<ShortcutAction value="create">{children}</ShortcutAction>
				</EmptyContent>
			) : null}
		</Empty>
	);
	return size === "sm" ? body : <div className="frame">{body}</div>;
}

/** "X not found" with a way back to the list. */
export function NotFoundState({
	icon,
	noun,
	backHref,
	backLabel = `Back to ${noun}s`,
	description = "It may have been deleted.",
}: {
	icon: IconType;
	noun: string;
	backHref: string;
	backLabel?: string;
	description?: string;
}) {
	return (
		<EmptyState
			icon={icon}
			title={`${sentenceCase(noun)} not found`}
			description={description}
		>
			<Button nativeButton={false} render={<Link href={backHref} />}>
				{backLabel}
			</Button>
		</EmptyState>
	);
}

/** "You don't have access to X" with a way back: what a member sees at a
    URL their role doesn't include, instead of the page or an error. */
export function AccessDeniedState({
	what,
	backHref = "/projects",
	backLabel = "Back to projects",
}: {
	/** "this server", "servers". */
	what: string;
	backHref?: string;
	backLabel?: string;
}) {
	return (
		<EmptyState
			icon={LockIcon}
			title={`You don't have access to ${what}`}
			description={`Your role doesn't include ${what}. Ask an administrator to grant you access if you need it.`}
		>
			<Button nativeButton={false} render={<Link href={backHref} />}>
				{backLabel}
			</Button>
		</EmptyState>
	);
}

/* ----------------------------------------------------------------- badges */

/** The tone as a dot class, for status dots beside text. */
export function toneDotClassName(tone: BadgeTone): string {
	switch (tone) {
		case "success":
			return "bg-success";
		case "destructive":
			return "bg-destructive";
		case "warning":
			return "bg-warning";
		case "info":
			return "bg-info";
		case "secondary":
			return "bg-muted-foreground";
		case "outline":
			return "bg-foreground";
	}
}

/** Dot + word status badge. */
export function ToneBadge({ tone, label }: { tone: BadgeTone; label: string }) {
	return (
		<Badge variant={tone} dot>
			{label}
		</Badge>
	);
}

/* ------------------------------------------------------------- values */

export async function copyToClipboard(value: string, label?: string) {
	await navigator.clipboard.writeText(value);
	toast.success(label ? `${label} copied` : "Copied");
}

export function CopyButton({
	value,
	label,
}: {
	value: string;
	label?: string;
}) {
	const [copied, setCopied] = React.useState(false);
	const timer = React.useRef<number | null>(null);

	React.useEffect(() => {
		return () => {
			if (timer.current) window.clearTimeout(timer.current);
		};
	}, []);

	async function copy() {
		await copyToClipboard(value, label);
		setCopied(true);
		if (timer.current) window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setCopied(false), 1500);
	}

	return (
		<Button
			type="button"
			variant="ghost"
			size="icon-xs"
			aria-label={label ? `Copy ${label}` : "Copy"}
			onClick={() => void copy()}
		>
			{copied ? <CheckIcon /> : <CopyIcon />}
		</Button>
	);
}

/** IDs, IPs, env keys: mono 13px, optionally copyable. */
export function MonoValue({
	children,
	copyValue,
}: {
	children: React.ReactNode;
	copyValue?: string;
}) {
	return (
		<span className="inline-flex max-w-full items-center gap-1">
			<code className="truncate font-mono text-[13px]">{children}</code>
			{copyValue ? <CopyButton value={copyValue} /> : null}
		</span>
	);
}

/** Monospace well for source and payloads, with an optional copy button. */
export function CodeWell({
	children,
	copyValue,
	className,
}: {
	children: React.ReactNode;
	copyValue?: string;
	className?: string;
}) {
	return (
		<div className="relative">
			<pre
				className={cn(
					"overflow-x-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-4 font-mono text-mono",
					copyValue && "pr-12",
					className,
				)}
			>
				{children}
			</pre>
			{copyValue ? (
				<div className="absolute top-3 right-3">
					<CopyButton value={copyValue} />
				</div>
			) : null}
		</div>
	);
}

/* ------------------------------------------------------------------ menus */

export function MoreMenu({ children }: { children: React.ReactNode }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="More options"
						className="text-muted-foreground"
					/>
				}
			>
				<MoreIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-48">
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// Room the bar's own edges and gaps take, and what "More" needs.
const BAR_CHROME = 22;
const BAR_GAP = 4;
const BAR_MORE = 84;

/** The bar of bulk actions, floating at the bottom of the content column
    while rows are selected. It is never wider than its column: the actions
    that fit are shown and the rest fold into "More". At the end of the list
    it sits under the last row instead of on it. */
export function SelectionBar({
	count,
	onClear,
	children,
}: {
	count: number;
	onClear: () => void;
	/** One element per action; no fragments. */
	children: React.ReactNode;
}) {
	useShortcut("Escape", onClear, { enabled: count > 0, priority: 20 });
	const items = React.Children.toArray(children);
	const total = items.length;
	const shown = count > 0;
	const column = React.useRef<HTMLDivElement>(null);
	const lead = React.useRef<HTMLDivElement>(null);
	const row = React.useRef<HTMLDivElement>(null);
	const widths = React.useRef<number[]>([]);
	const [fit, setFit] = React.useState(total);
	const [more, setMore] = React.useState(false);
	React.useLayoutEffect(() => {
		const outer = column.current;
		if (!shown || !outer) return;
		const measure = () => {
			const cells = row.current?.children ?? [];
			for (let i = 0; i < cells.length; i++) {
				widths.current[i] = (cells[i] as HTMLElement).offsetWidth;
			}
			widths.current.length = Math.min(widths.current.length, total);
			// An action not measured yet is shown once, to learn its width.
			if (widths.current.length < total) return setFit(total);
			const room =
				outer.clientWidth - (lead.current?.offsetWidth ?? 0) - BAR_CHROME;
			const all = widths.current.reduce((sum, w) => sum + w + BAR_GAP, 0);
			if (all <= room) return setFit(total);
			let used = BAR_MORE;
			let next = 0;
			while (next < total && used + widths.current[next] + BAR_GAP <= room) {
				used += widths.current[next] + BAR_GAP;
				next++;
			}
			setFit(next);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(outer);
		return () => observer.disconnect();
	}, [shown, total, fit]);
	if (!shown) return null;
	return (
		<div
			ref={column}
			className="pointer-events-none sticky bottom-4 z-40 order-last mt-auto flex justify-center pt-3"
		>
			<div
				role="toolbar"
				aria-label="Bulk actions"
				className="pointer-events-auto flex max-w-full animate-in items-center gap-1 rounded-xl border border-popover-border bg-popover p-1.5 text-popover-foreground shadow-float duration-200 fade-in slide-in-from-bottom-2 motion-reduce:animate-none"
			>
				<div ref={lead} className="flex shrink-0 items-center gap-1">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Clear selection"
						aria-keyshortcuts="Escape"
						onClick={onClear}
					>
						<CloseIcon />
					</Button>
					<p className="whitespace-nowrap pr-2 pl-0.5 font-medium text-sm tabular-nums">
						{count} selected
					</p>
					<Separator orientation="vertical" className="mr-1 h-5" />
				</div>
				<ShortcutAction value="delete">
					<div ref={row} className="flex min-w-0 items-center gap-1">
						{items.slice(0, fit).map((item, index) => (
							<span key={index} className="flex shrink-0">
								{item}
							</span>
						))}
					</div>
					{fit < total ? (
						<Popover open={more} onOpenChange={setMore}>
							<PopoverTrigger
								render={<Button variant="ghost" size="sm" autoIcon={false} />}
							>
								<MoreIcon data-icon="inline-start" />
								More
							</PopoverTrigger>
							{/* Kept in the page while closed, so a dialog an action
							    opened from here outlives the list. */}
							<PopoverContent
								keepMounted
								side="top"
								align="end"
								sideOffset={10}
								className="w-44 gap-0.5 p-1 [&_button]:w-full [&_button]:justify-start"
								onClick={() => setMore(false)}
							>
								{items.slice(fit).map((item, index) => (
									<span key={index} className="flex">
										{item}
									</span>
								))}
							</PopoverContent>
						</Popover>
					) : null}
				</ShortcutAction>
			</div>
		</div>
	);
}

/* ---------------------------------------------------------------- dialogs */

export function ConfirmDialog({
	open,
	onOpenChange,
	title,
	description,
	confirmLabel = "Delete",
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: string;
	confirmLabel?: string;
	onConfirm: () => unknown | Promise<unknown>;
}) {
	const { scope: confirmScope, button: confirmButton } =
		useConfirmShortcut(open);
	const modifier = useShortcutModifier();
	const [pending, setPending] = React.useState(false);
	const [error, setError] = React.useState("");
	const ConfirmIcon = actionIcon(confirmLabel);
	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (!pending) onOpenChange(next);
			}}
		>
			<AlertDialogContent ref={confirmScope}>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<Button
						ref={confirmButton}
						aria-keyshortcuts={
							modifier === "⌘" ? "Meta+Enter" : "Control+Enter"
						}
						variant="destructive"
						disabled={pending}
						onClick={async () => {
							setPending(true);
							setError("");
							try {
								await onConfirm();
								onOpenChange(false);
							} catch (e) {
								setError(errorMessage(e));
							} finally {
								setPending(false);
							}
						}}
					>
						{ConfirmIcon ? (
							<ConfirmIcon aria-hidden="true" data-icon="inline-start" />
						) : null}
						{confirmLabel} <Kbd aria-hidden="true">{modifier} Enter</Kbd>
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** A confirmation for what cannot be undone: the button stays off until the
    phrase is typed, and the acknowledgement ticked when there is one. */
export function TypeToConfirmDialog(props: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: React.ReactNode;
	/** What has to be typed, exactly. */
	phrase: string;
	acknowledgement?: string;
	confirmLabel: string;
	onConfirm: () => unknown | Promise<unknown>;
	/** What is about to go, shown under the description. */
	children?: React.ReactNode;
}) {
	return (
		<AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
			{/* Mounted per opening, so the phrase is typed afresh each time. */}
			{props.open ? <TypeToConfirmForm {...props} /> : null}
		</AlertDialog>
	);
}

function TypeToConfirmForm({
	onOpenChange,
	title,
	description,
	phrase,
	acknowledgement,
	confirmLabel,
	onConfirm,
	children,
}: React.ComponentProps<typeof TypeToConfirmDialog>) {
	const { scope: confirmScope, button: confirmButton } =
		useConfirmShortcut(true);
	const modifier = useShortcutModifier();
	const id = React.useId();
	const [typed, setTyped] = React.useState("");
	const [acknowledged, setAcknowledged] = React.useState(false);
	const [pending, setPending] = React.useState(false);
	const [error, setError] = React.useState("");
	const ready = typed === phrase && (acknowledged || !acknowledgement);

	return (
		<AlertDialogContent size="md" ref={confirmScope}>
			<form
				method="post"
				className="contents"
				onSubmit={async (event) => {
					event.preventDefault();
					if (!ready || pending) return;
					setPending(true);
					setError("");
					try {
						await onConfirm();
						onOpenChange(false);
					} catch (e) {
						setError(errorMessage(e));
					} finally {
						setPending(false);
					}
				}}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				{children}
				<FieldGroup>
					<Field>
						<FieldLabel htmlFor={id} className="font-normal">
							<span>
								Type <span className="select-all font-medium">{phrase}</span> to
								confirm.
							</span>
						</FieldLabel>
						<Input
							id={id}
							value={typed}
							autoComplete="off"
							onChange={(event) => setTyped(event.target.value)}
							autoFocus
						/>
					</Field>
					{acknowledgement ? (
						<Field orientation="horizontal" className="items-start">
							<Checkbox
								id={`${id}-ack`}
								checked={acknowledged}
								onCheckedChange={(checked) => setAcknowledged(checked === true)}
							/>
							<FieldLabel htmlFor={`${id}-ack`} className="font-normal">
								{acknowledgement}
							</FieldLabel>
						</Field>
					) : null}
				</FieldGroup>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel type="button">Cancel</AlertDialogCancel>
					<Button
						ref={confirmButton}
						aria-keyshortcuts={
							modifier === "⌘" ? "Meta+Enter" : "Control+Enter"
						}
						type="submit"
						variant="destructive"
						disabled={!ready || pending}
					>
						{confirmLabel} <Kbd aria-hidden="true">{modifier} Enter</Kbd>
					</Button>
				</AlertDialogFooter>
			</form>
		</AlertDialogContent>
	);
}

/** One text value, asked for in a dialog: a rename, an alias. The value is
    trimmed, and `validate` returns what is wrong with it, or null. */
export function TextFieldDialog(props: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: string;
	label: string;
	value: string;
	validate: (value: string) => string | null;
	onSubmit: (value: string) => unknown | Promise<unknown>;
	mono?: boolean;
}) {
	return (
		<Dialog open={props.open} onOpenChange={props.onOpenChange}>
			{/* Mounted per opening, so the field starts from the current value. */}
			{props.open ? <TextFieldDialogForm {...props} /> : null}
		</Dialog>
	);
}

function TextFieldDialogForm({
	onOpenChange,
	title,
	description,
	label,
	value: initial,
	validate,
	onSubmit,
	mono,
}: React.ComponentProps<typeof TextFieldDialog>) {
	const [pending, setPending] = React.useState(false);
	const id = React.useId();
	const [value, setValue] = React.useState(initial);
	const [error, setError] = React.useState<string | null>(null);

	return (
		<DialogContent className="sm:max-w-md">
			<form
				method="post"
				onSubmit={async (event) => {
					event.preventDefault();
					const next = value.trim();
					const problem = validate(next);
					if (problem) {
						setError(problem);
						return;
					}
					if (pending) return;
					setPending(true);
					try {
						await onSubmit(next);
						onOpenChange(false);
					} catch (e) {
						setError(errorMessage(e));
					} finally {
						setPending(false);
					}
				}}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<FieldGroup className="py-4">
					<Field>
						<FieldLabel htmlFor={id}>{label}</FieldLabel>
						<Input
							id={id}
							value={value}
							className={mono ? "font-mono" : undefined}
							onChange={(event) => {
								setValue(event.target.value);
								setError(null);
							}}
							autoFocus
						/>
						{error ? <FieldError>{error}</FieldError> : null}
					</Field>
				</FieldGroup>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" />}>
						Cancel
					</DialogClose>
					<Button type="submit" disabled={pending}>
						Save
					</Button>
				</DialogFooter>
			</form>
		</DialogContent>
	);
}
