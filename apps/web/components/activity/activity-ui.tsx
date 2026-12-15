"use client";

import { createContext, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { ActivityIcon } from "@/components/glyphs";
import { SectionMenu } from "@/components/shell/section-menu";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { PageHeader } from "@/components/ui-kit/primitives";
import { ShortcutAction } from "@/lib/dashboard/use-shortcut";
import { activityNav, visibleItems } from "@/lib/navigation";
import type { OptionNames } from "@/lib/option-icons";
import { usePermissions } from "@/lib/permissions";
import { usePathname } from "@/lib/router";
import { cn } from "@/lib/utils";

/* Where the open view puts its header button. */
const HeaderActions = createContext<HTMLElement | null>(null);

/** `/activity/*`: Activity's views as rows of the second sidebar, and
    Activity's header above the open view. A page under a view (a job, a
    schedule's runs) is a page of its own and renders as it is. */
export function ActivityFrame({ children }: { children: React.ReactNode }) {
	const permissions = usePermissions();
	const pathname = usePathname();
	const [actions, setActions] = useState<HTMLElement | null>(null);
	const menu = (
		<SectionMenu
			menu={{
				label: "Activity",
				head: {
					mark: <ActivityIcon />,
					title: "Activity",
					detail: "Across projects and servers",
				},
				groups: [
					{
						items: visibleItems(activityNav, permissions).map((item) => ({
							title: item.title,
							href: item.url,
							icon: item.icon,
						})),
					},
				],
			}}
		/>
	);
	if (!activityNav.some((item) => item.url === pathname)) {
		return (
			<>
				{menu}
				{children}
			</>
		);
	}
	return (
		<HeaderActions value={actions}>
			{menu}
			<div className="flex w-full flex-col gap-6 pb-10">
				<PageHeader
					title="Activity"
					description="Deployments, scheduled jobs and requests across your projects and servers."
					actionsRef={setActions}
				/>
				{children}
			</div>
		</HeaderActions>
	);
}

/** One of Activity's views under the frame's header. `actions` is
    the view's header button. */
export function ActivityPage({
	actions,
	children,
}: {
	actions?: React.ReactNode;
	children: React.ReactNode;
}) {
	const slot = useContext(HeaderActions);
	return (
		<>
			{slot && actions
				? createPortal(
						<ShortcutAction value="create">{actions}</ShortcutAction>,
						slot,
					)
				: null}
			{children}
		</>
	);
}

/** "Project  All ▾": a compact filter select with its label inside. */
export function FilterSelect({
	label,
	value,
	onValueChange,
	options,
	allLabel = "All",
	names,
}: {
	label: string;
	value: string;
	onValueChange: (value: string) => void;
	options: { value: string; label: string }[];
	allLabel?: string;
	/** What the options name when they are names (projects, servers). */
	names?: OptionNames;
}) {
	return (
		<Select value={value} onValueChange={onValueChange} names={names}>
			<SelectTrigger aria-label={label}>
				<span className="text-muted-foreground">{label}</span>
				<span className="font-medium">
					<SelectValue />
				</span>
			</SelectTrigger>
			<SelectContent align="start">
				<SelectItem value="all">{allLabel}</SelectItem>
				{options.map((option) => (
					<SelectItem key={option.value} value={option.value}>
						{option.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** A two-line cell: main text, muted line under it. */
export function TwoLine({
	primary,
	secondary,
	className,
}: {
	primary: React.ReactNode;
	secondary?: React.ReactNode;
	className?: string;
}) {
	return (
		<div className={cn("flex min-w-0 flex-col", className)}>
			<span className="truncate">{primary}</span>
			{secondary ? (
				<span className="truncate text-[13px] text-muted-foreground leading-4">
					{secondary}
				</span>
			) : null}
		</div>
	);
}
