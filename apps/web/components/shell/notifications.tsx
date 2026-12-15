"use client";

import { useEffect, useState } from "react";
import {
	ArrowRightIcon,
	CheckIcon,
	type IconType,
	MailIcon,
	NotificationsIcon,
	UpdateIcon,
} from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@/components/ui/popover";
import { IconTile, type Tone } from "@/components/ui-kit/callout";
import { usePathname } from "@/lib/router";
import Link from "@/lib/router/link";
import { HeaderButton, useAvailableUpdate } from "./header-controls";
import { usePendingInvitations } from "./invitations-bell";

type Notice = {
	id: string;
	tone: Tone;
	icon: IconType;
	title: string;
	description: string;
	action: string;
	href: string;
};

/** What waits for this account: a release to install (instance admins) and
    the invitations it has not answered. */
function useNotices(): Notice[] {
	const latest = useAvailableUpdate();
	const invitations = usePendingInvitations();
	return [
		...(latest
			? [
					{
						id: "update",
						tone: "violet" as const,
						icon: UpdateIcon,
						title: `Panara Cloud ${latest} is available`,
						description: "See what changed and install it when it suits you.",
						action: "See what's new",
						href: "/whats-new",
					},
				]
			: []),
		...invitations.map((invitation) => ({
			id: invitation.id,
			tone: "success" as const,
			icon: MailIcon,
			title: `Invitation to ${invitation.organizationName ?? "an organization"}`,
			description: `You were invited as ${invitation.role}. Open it to accept or decline.`,
			action: "View invitation",
			href: `/invitation?id=${invitation.id}`,
		})),
	];
}

/** The bell on the header band: a panel of cards, one per thing to act on,
    each with its icon tile, a line of detail and its action. */
export function Notifications() {
	const notices = useNotices();
	const count = notices.length;
	const [open, setOpen] = useState(false);
	const pathname = usePathname();
	// A page opened from the panel takes its place.
	useEffect(() => setOpen(false), [pathname]);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<HeaderButton
						tooltip="Notifications"
						className="relative"
						aria-label={
							count > 0 ? `Notifications: ${count} new` : "Notifications"
						}
					/>
				}
			>
				<NotificationsIcon />
				{count > 0 && (
					<span className="absolute top-0.5 right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-header-badge px-1 font-semibold text-[10px] text-white leading-none tabular-nums ring-2 ring-header">
						{count}
					</span>
				)}
			</PopoverTrigger>
			<PopoverContent
				align="end"
				side="bottom"
				sideOffset={8}
				className="max-h-[min(36rem,calc(100svh-5rem))] w-[26rem] max-w-[calc(100vw-1rem)] gap-0 overflow-y-auto rounded-3xl bg-background p-2"
			>
				<PopoverTitle className="px-3 pt-2 pb-3 font-medium text-base">
					Notifications
				</PopoverTitle>
				{count === 0 ? (
					<div className="flex flex-col items-center gap-1 rounded-2xl bg-card px-4 py-8 text-center">
						<span className="mb-2 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
							<CheckIcon className="size-[18px]" />
						</span>
						<p className="font-medium">You're all caught up</p>
						<p className="text-muted-foreground">
							Updates and invitations show up here.
						</p>
					</div>
				) : (
					<ul className="divide-y divide-border rounded-2xl bg-card">
						{notices.map((notice) => (
							<li key={notice.id} className="flex items-start gap-3 p-4">
								<IconTile icon={notice.icon} tone={notice.tone} />
								<div className="flex min-w-0 flex-1 flex-col items-start gap-1">
									<p className="text-pretty font-semibold leading-snug">
										{notice.title}
									</p>
									<p className="text-pretty text-muted-foreground text-[13px]">
										{notice.description}
									</p>
									<Button
										variant="outline"
										className="mt-2"
										nativeButton={false}
										render={
											<Link href={notice.href}>
												{notice.action}
												<ArrowRightIcon data-icon="inline-end" />
											</Link>
										}
									/>
								</div>
							</li>
						))}
					</ul>
				)}
			</PopoverContent>
		</Popover>
	);
}
