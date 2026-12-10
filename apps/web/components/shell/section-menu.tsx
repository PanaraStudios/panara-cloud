"use client";

import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	type IconType,
} from "@/components/glyphs";
import { Skeleton } from "@/components/ui/skeleton";
import { useShortcut } from "@/lib/dashboard/use-shortcut";
import { usePathname, useRouter } from "@/lib/router";
import Link from "@/lib/router/link";
import { isExpanded, openRows } from "@/lib/section-nav";
import { cn } from "@/lib/utils";
import { RowSlide } from "./row-slide";

// The second sidebar: the open area's own menu (a service's sections, a
// server's, Settings' pages). The page declares it once with
// `<SectionMenu menu={…} />`; the shell draws it beside the page on a
// tablet or wider and in the menu sheet on a phone, and the number keys
// open its rows.

export type SectionItem = {
	title: string;
	href: string;
	/** A glyph, or `mark` for a logo or monogram. */
	icon?: IconType;
	mark?: React.ReactNode;
	/** What a trailing dot stands for ("Changes waiting for a deploy"). */
	dot?: string;
	/** Drawn at the end of the row (a status dot with its word). */
	trailing?: React.ReactNode;
	children?: SectionItem[];
	/** The children are sections of one page: switching between them moves
	    the URL without a navigation, so an open form keeps what was typed. */
	inPage?: boolean;
};

export type SectionGroup = { heading?: string; items: SectionItem[] };

export type SectionMenuSpec = {
	/** Names the menu's landmark: the area's own name. */
	label: string;
	head: {
		mark: React.ReactNode;
		title: string;
		/** A status where the page header shows one, or a short line. */
		detail?: React.ReactNode;
	};
	/** A first row back to the area this one sits in ("‹ Storefront"). */
	back?: { label: string; href: string };
	groups: SectionGroup[];
};

type Entry = { owner: object; spec: SectionMenuSpec } | null;

let entry: Entry = null;
const listeners = new Set<() => void>();
const publish = (next: Entry) => {
	entry = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

/** The menu the open page declared, null while it loads. */
export const useSectionMenu = () =>
	useSyncExternalStore(
		subscribe,
		() => entry?.spec ?? null,
		() => null,
	);

/** Declares the open area's menu. Drawn before the browser paints, so the
    second sidebar never shows empty after its page did. */
export function SectionMenu({ menu }: { menu: SectionMenuSpec }) {
	const owner = useRef({}).current;
	useLayoutEffect(() => {
		publish({ owner, spec: menu });
	});
	useLayoutEffect(
		() => () => {
			if (entry?.owner === owner) publish(null);
		},
		[owner],
	);
	return null;
}

const topRows = (spec: SectionMenuSpec) =>
	spec.groups.flatMap((group) => group.items);

/** `1` … `9` open the menu's first nine rows in order; a row that folds
    out opens its first page. */
function RowShortcut({ index, href }: { index: number; href: string }) {
	const router = useRouter();
	useShortcut(String(index + 1), () => router.push(href));
	return null;
}

export function SectionShortcuts() {
	const spec = useSectionMenu();
	if (!spec) return null;
	return topRows(spec)
		.slice(0, 9)
		.map((row, index) => (
			<RowShortcut
				key={row.href}
				index={index}
				href={row.children?.[0]?.href ?? row.href}
			/>
		));
}

// Moves the URL without a navigation; `usePathname` follows it.
const openInPage = (href: string) => {
	window.history.pushState(null, "", href);
	window.scrollTo({ top: 0 });
};

const row =
	"flex w-full min-w-0 items-center gap-3 rounded-xl px-3 text-left text-muted-foreground text-sm outline-hidden ring-sidebar-ring transition-[color,background-color,box-shadow] hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 [&_svg]:size-4 [&_svg]:shrink-0";
const openRow =
	"bg-sidebar-active font-medium text-foreground shadow-xs hover:bg-sidebar-active";

function Dot({ label }: { label: string }) {
	return (
		<span
			role="img"
			aria-label={label}
			className="size-1.5 shrink-0 rounded-full bg-warning"
		/>
	);
}

function RowBody({ item }: { item: SectionItem }) {
	return (
		<>
			{item.mark ? (
				<span className="flex size-4 shrink-0 items-center justify-center">
					{item.mark}
				</span>
			) : item.icon ? (
				<item.icon />
			) : null}
			<span className="min-w-0 flex-1 truncate">{item.title}</span>
			{item.trailing}
			{item.dot ? <Dot label={item.dot} /> : null}
		</>
	);
}

function ChildRows({
	parent,
	current,
	pathname,
}: {
	parent: SectionItem;
	current: SectionItem | undefined;
	pathname: string;
}) {
	const children = parent.children ?? [];
	// Only while one of these sections is the page: from a page under one
	// (a form), a link keeps its own unsaved-changes guard.
	const inPage =
		parent.inPage &&
		(pathname === parent.href ||
			children.some((child) => child.href === pathname));
	return (
		<ul
			className="mt-0.5 ml-5 flex flex-col gap-0.5 border-foreground/15 border-l pl-2 motion-safe:fade-in-0 motion-safe:animate-in motion-safe:duration-150"
			aria-label={parent.title}
		>
			{children.map((child) => {
				const open = child === current;
				return (
					<li key={child.href}>
						<Link
							href={child.href}
							aria-current={open ? "page" : undefined}
							className={cn(
								row,
								"h-8 gap-2.5 rounded-lg px-2.5 max-md:h-10",
								open && openRow,
							)}
							onClick={(event) => {
								if (!inPage || event.metaKey || event.ctrlKey || event.shiftKey)
									return;
								event.preventDefault();
								if (!open) openInPage(child.href);
							}}
						>
							<RowBody item={child} />
						</Link>
					</li>
				);
			})}
		</ul>
	);
}

/** The menu itself: the way back, the head, then its rows by group. */
export function SectionNav({
	spec,
	before,
	className,
}: {
	spec: SectionMenuSpec;
	/** A row above the menu (the phone sheet's "‹ Main menu"). */
	before?: React.ReactNode;
	className?: string;
}) {
	const pathname = usePathname();
	const rows = topRows(spec);
	const { current, parent } = openRows(pathname, rows);
	const [toggled, setToggled] = useState<Record<string, boolean>>({});
	// Arriving under another row opens it, whatever was folded before.
	const [holder, setHolder] = useState(parent?.href);
	if (holder !== parent?.href) {
		setHolder(parent?.href);
		setToggled({});
	}
	const list = useRef<HTMLDivElement>(null);
	// A page far down a long list (a service among many) is scrolled to.
	useEffect(() => {
		list.current
			?.querySelector('[aria-current="page"]')
			?.scrollIntoView({ block: "nearest" });
	}, [pathname]);

	return (
		<nav
			aria-label={spec.label}
			className={cn("flex min-h-0 flex-1 flex-col", className)}
		>
			<div
				ref={list}
				className="no-scrollbar relative isolate min-h-0 flex-1 overflow-y-auto p-3"
			>
				<RowSlide />
				{before}
				{spec.back ? (
					<Link
						href={spec.back.href}
						className={cn(row, "mb-1 h-8 gap-2 px-2 max-md:h-10")}
					>
						<ChevronLeftIcon />
						<span className="min-w-0 flex-1 truncate">{spec.back.label}</span>
					</Link>
				) : null}
				<div className="flex min-w-0 items-center gap-3 px-1 pt-1 pb-3">
					<span className="icon-tile flex size-9 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4">
						{spec.head.mark}
					</span>
					<div className="flex min-w-0 flex-col">
						<span className="truncate font-semibold text-foreground text-sm">
							{spec.head.title}
						</span>
						{spec.head.detail ? (
							<span className="flex min-w-0 items-center text-muted-foreground text-xs [&>*]:truncate [&>*]:text-xs">
								{spec.head.detail}
							</span>
						) : null}
					</div>
				</div>
				{spec.groups.map((group, index) => (
					<div key={index} className="flex flex-col">
						{group.heading ? <GroupHeading label={group.heading} /> : null}
						<ul className="flex flex-col gap-0.5">
							{group.items.map((item) => {
								if (item.children?.length) {
									const expanded = isExpanded(item.href, parent?.href, toggled);
									const holdsOpen = item === parent;
									return (
										<li key={item.href}>
											<button
												type="button"
												aria-expanded={expanded}
												className={cn(
													row,
													"h-9 max-md:h-10",
													holdsOpen && "font-medium text-foreground",
												)}
												onClick={() =>
													setToggled((state) => ({
														...state,
														[item.href]: !expanded,
													}))
												}
											>
												<RowBody item={item} />
												<ChevronRightIcon
													className={cn(
														"size-3.5! text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
														expanded && "rotate-90",
													)}
												/>
											</button>
											{expanded ? (
												<ChildRows
													parent={item}
													current={holdsOpen ? current : undefined}
													pathname={pathname}
												/>
											) : null}
										</li>
									);
								}
								const open = item === current;
								const number = rows.indexOf(item) + 1;
								return (
									<li key={item.href}>
										<Link
											href={item.href}
											aria-current={open ? "page" : undefined}
											aria-keyshortcuts={
												number > 0 && number <= 9 ? String(number) : undefined
											}
											className={cn(row, "h-9 max-md:h-10", open && openRow)}
										>
											<RowBody item={item} />
										</Link>
									</li>
								);
							})}
						</ul>
					</div>
				))}
			</div>
		</nav>
	);
}

/** Small muted text with a hairline running to its right. */
export function GroupHeading({
	label,
	className,
}: {
	label: string;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex h-8 items-center gap-2 px-3 pt-2 text-faint-foreground text-xs",
				className,
			)}
		>
			<span className="shrink-0">{label}</span>
			<span aria-hidden className="h-px min-w-4 flex-1 bg-foreground/10" />
		</div>
	);
}

/** What the second sidebar shows while its page loads. */
export function SectionNavSkeleton() {
	return (
		<div aria-hidden className="flex flex-col gap-2 p-3">
			<div className="flex items-center gap-3 px-1 pt-1 pb-3">
				<Skeleton className="size-9 rounded-lg" />
				<div className="flex flex-1 flex-col gap-1.5">
					<Skeleton className="h-3.5 w-28" />
					<Skeleton className="h-3 w-16" />
				</div>
			</div>
			{[0, 1, 2, 3, 4].map((index) => (
				<Skeleton key={index} className="h-7 w-full rounded-lg" />
			))}
		</div>
	);
}
