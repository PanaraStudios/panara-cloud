"use client";

import { useState } from "react";
import {
	CloseIcon,
	GoToIcon,
	type IconType,
	InfoIcon,
	LayersIcon,
	ListIcon,
	LogsIcon,
	NoResultsIcon,
	PackageIcon,
	SearchIcon,
	ServerIcon,
	SettingsIcon,
	ShortcutsIcon,
} from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { IconTile } from "@/components/ui-kit/callout";
import {
	ACCOUNT_SHORTCUT,
	SERVER_SHORTCUTS,
	SERVICE_SHORTCUTS,
} from "@/lib/dashboard/shortcuts";
import { useShortcutModifier } from "@/lib/dashboard/use-shortcut";
import { orgNav } from "@/lib/navigation";

export function NavigationKeys({ shortcut }: { shortcut?: string }) {
	return shortcut ? (
		<span className="ml-auto flex items-center gap-1">
			<Kbd>G</Kbd>
			<Kbd>{shortcut.toUpperCase()}</Kbd>
		</span>
	) : null;
}

/* How the keys of a shortcut relate: held together, pressed one after the
   other, or any key from the first to the last. */
type Keys = { keys: string[]; join?: "then" | "to" };
type Group = { title: string; icon: IconType; items: [string, Keys][] };

const together = (...keys: string[]): Keys => ({ keys });
const goTo = (letter: string): Keys => ({
	keys: ["G", letter.toUpperCase()],
	join: "then",
});

const keycap = "h-6 min-w-6 rounded-md px-1.5 text-[12px]";

function Keycaps({ keys, join }: Keys) {
	return (
		<dd className="flex shrink-0 items-center gap-1">
			{keys.map((key, index) => (
				<span key={key} className="flex items-center gap-1">
					{join && index > 0 ? (
						<span className="px-0.5 text-muted-foreground text-xs">{join}</span>
					) : null}
					<Kbd className={keycap}>{key}</Kbd>
				</span>
			))}
		</dd>
	);
}

export function ShortcutsDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const mod = useShortcutModifier();
	const [filter, setFilter] = useState("");
	const go = (rows: readonly (readonly [string, string, unknown])[]) =>
		rows.map(([letter, title]) => [title, goTo(letter)] as [string, Keys]);
	const groups: Group[] = [
		{
			title: "General",
			icon: SettingsIcon,
			items: [
				["Command menu", together(mod, "K")],
				["This list", together("?")],
				["Close, or back from a detail page", together("Esc")],
				["Confirm a dialog", together(mod, "↵")],
			],
		},
		{
			title: "Go to",
			icon: GoToIcon,
			items: [
				...orgNav
					.filter((item) => item.shortcut)
					.map(
						(item) => [item.title, goTo(item.shortcut ?? "")] as [string, Keys],
					),
				["Your account", goTo(ACCOUNT_SHORTCUT)],
			],
		},
		{
			title: "Side menu and sections",
			icon: LayersIcon,
			items: [
				["Open one of the first nine rows", { keys: ["1", "9"], join: "to" }],
				["Previous settings page or section", together("[")],
				["Next settings page or section", together("]")],
			],
		},
		{
			title: "Inside a service",
			icon: PackageIcon,
			items: go(SERVICE_SHORTCUTS),
		},
		{
			title: "Inside a server",
			icon: ServerIcon,
			items: go(SERVER_SHORTCUTS),
		},
		{
			title: "Lists and forms",
			icon: ListIcon,
			items: [
				["Search / filter", together("/")],
				["Next row", together("J")],
				["Previous row", together("K")],
				["Open the row", together("↵")],
				["Select the row", together("X")],
				["Delete the selected services", together("⌫")],
				["New, add or create", together("C")],
				["Save", together(mod, "S")],
				["Save or create a form", together(mod, "↵")],
			],
		},
		{
			title: "Log viewer",
			icon: LogsIcon,
			items: [
				["Previous entry", together("↑")],
				["Next entry", together("↓")],
				["Open the entry", together("↵")],
				["Close the entry", together("Esc")],
				["Copy the entry", together(mod, "C")],
			],
		},
	];
	const needle = filter.trim().toLowerCase();
	/* A group whose name matches shows whole; otherwise only its matching rows. */
	const visible = groups
		.map((group) =>
			group.title.toLowerCase().includes(needle)
				? group
				: {
						...group,
						items: group.items.filter(([label]) =>
							label.toLowerCase().includes(needle),
						),
					},
		)
		.filter((group) => group.items.length > 0);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				onOpenChange(next);
				if (!next) setFilter("");
			}}
		>
			<DialogContent
				className="flex max-h-[min(46rem,calc(100svh-2rem))] flex-col gap-0 overflow-hidden rounded-3xl bg-background p-2 sm:max-w-3xl"
				showCloseButton={false}
			>
				<DialogHeader className="flex-row flex-wrap items-center gap-3 px-3 pt-2 pb-3">
					<IconTile icon={ShortcutsIcon} />
					<div className="flex min-w-0 flex-1 flex-col">
						<DialogTitle>Keyboard shortcuts</DialogTitle>
						<DialogDescription className="text-[13px]">
							Press G, then a letter, to go somewhere.
						</DialogDescription>
					</div>
					<InputGroup className="order-last w-full bg-card sm:order-none sm:w-60">
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							value={filter}
							onChange={(event) => setFilter(event.target.value)}
							placeholder="Filter shortcuts"
							aria-label="Filter shortcuts"
						/>
						<InputGroupAddon align="inline-end" className="max-sm:hidden">
							<Kbd>Esc</Kbd>
						</InputGroupAddon>
					</InputGroup>
					<DialogClose
						render={
							<Button variant="ghost" size="icon-lg" aria-label="Close" />
						}
					>
						<CloseIcon className="size-[18px]" />
					</DialogClose>
				</DialogHeader>
				<div className="custom-logs-scrollbar min-h-0 flex-1 overflow-y-auto rounded-2xl">
					{visible.length === 0 ? (
						<div className="flex flex-col items-center gap-1 rounded-2xl bg-card px-4 py-10 text-center">
							<span className="mb-2 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
								<NoResultsIcon className="size-[18px]" />
							</span>
							<p className="font-medium">No shortcut matches</p>
							<p className="text-muted-foreground">
								Nothing is called “{filter.trim()}”. Try another word.
							</p>
						</div>
					) : (
						<div className="-mb-2 gap-2 sm:columns-2">
							{visible.map((group) => (
								<section
									key={group.title}
									className="mb-2 break-inside-avoid rounded-2xl bg-card p-1.5"
								>
									<h3 className="flex items-center gap-2 px-2.5 pt-2 pb-1.5 font-medium text-[13px] text-muted-foreground">
										<group.icon className="size-4" />
										{group.title}
									</h3>
									<dl className="flex flex-col">
										{group.items.map(([label, keys]) => (
											<div
												key={label}
												className="flex min-h-9 items-center justify-between gap-3 rounded-lg px-2.5 py-1 hover:bg-muted"
											>
												<dt className="min-w-0 text-pretty">{label}</dt>
												<Keycaps {...keys} />
											</div>
										))}
									</dl>
								</section>
							))}
						</div>
					)}
				</div>
				<p className="flex items-start gap-2 px-3 pt-3 pb-1.5 text-[13px] text-muted-foreground">
					<InfoIcon className="mt-0.5 size-4 shrink-0" />
					<span className="text-pretty">
						Deploy, restart and stop have no single key on purpose. Run them
						from the command menu ({mod}K) so they can&apos;t fire by accident.
					</span>
				</p>
			</DialogContent>
		</Dialog>
	);
}
