"use client";

import { useTheme } from "next-themes";
import { useRef, useState } from "react";
import useResizeObserver from "use-resize-observer";
import {
	BackupIcon,
	ChevronRightIcon,
	ClockIcon,
	ComposeIcon,
	ContainerIcon,
	DatabaseIcon,
	DiskIcon,
	FolderIcon,
	HelpIcon,
	type IconType,
	LogsIcon,
	NotificationsIcon,
	PackageIcon,
	PullRequestIcon,
	ServerIcon,
	TemplateIcon,
	UsersIcon,
	VariablesIcon,
} from "@/components/glyphs";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@/components/ui/sheet";
import {
	figureHeight,
	HELP_TOPICS,
	type HelpTopic,
	helpTopic,
	topicForPath,
} from "@/lib/help/topics";
import { usePathname } from "@/lib/router";
import { cn } from "@/lib/utils";
import { HeaderButton } from "./header-controls";

const TOPIC_ICONS: Record<string, IconType> = {
	"03-projects": FolderIcon,
	"04-applications": ContainerIcon,
	"05-compose": ComposeIcon,
	"06-databases": DatabaseIcon,
	"08-servers": ServerIcon,
	"10-env-vars": VariablesIcon,
	"11-volumes": DiskIcon,
	"12-logs": LogsIcon,
	"13-previews": PullRequestIcon,
	"14-schedules": ClockIcon,
	"15-notifications": NotificationsIcon,
	"16-members": UsersIcon,
	"18-templates": TemplateIcon,
	"19-registries": PackageIcon,
	"21-panel-backups": BackupIcon,
};

// The width the figures were drawn for: the 420px sheet less its border.
const DRAWER_FRAME_WIDTH = 419;

/* The figure is a standalone page with its own inline script, so it runs in
   a sandboxed frame: scripts only, no same origin, and its own
   Content-Security-Policy with no network access (apps/web/server). Without
   same origin the panel cannot read its height, so the frame takes the
   height the sync script measured for this width. */
function HelpFigureFrame({ topic }: { topic: HelpTopic }) {
	const { resolvedTheme } = useTheme();
	const theme = resolvedTheme === "light" ? "light" : "dark";
	const { ref, width } = useResizeObserver<HTMLDivElement>();
	const height = figureHeight(topic, width ?? DRAWER_FRAME_WIDTH);
	return (
		<div ref={ref} className="w-full">
			<iframe
				src={`/help/${topic.slug}.html?theme=${theme}&bg=transparent${topic.hidesButtonWithShot ? "&shot" : ""}`}
				title={`${topic.title}: animated figure`}
				sandbox="allow-scripts"
				loading="lazy"
				referrerPolicy="no-referrer"
				className="block w-full border-0 bg-transparent"
				style={{ height, colorScheme: theme }}
			/>
		</div>
	);
}

function TopicList({
	topics,
	pageSlug,
	onPick,
	label,
}: {
	topics: readonly HelpTopic[];
	pageSlug: string | undefined;
	onPick: (slug: string) => void;
	label: string;
}) {
	return (
		<nav aria-label="Help topics" className="px-2 pt-3 pb-4">
			<h3 className="px-2 pb-1.5 font-medium text-muted-foreground text-xs">
				{label}
			</h3>
			<ul className="flex flex-col">
				{topics.map((topic) => {
					const Icon = TOPIC_ICONS[topic.slug] ?? HelpIcon;
					return (
						<li key={topic.slug}>
							<button
								type="button"
								onClick={() => onPick(topic.slug)}
								className="group/topic flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-foreground text-sm outline-hidden transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid [&_svg]:size-4 [&_svg]:shrink-0"
							>
								<Icon className="text-muted-foreground" />
								<span className="min-w-0 flex-1 truncate">{topic.title}</span>
								{topic.slug === pageSlug ? (
									<span className="shrink-0 text-muted-foreground text-xs">
										This page
									</span>
								) : null}
								<ChevronRightIcon className="text-muted-foreground transition-transform group-hover/topic:translate-x-0.5 motion-reduce:transform-none" />
							</button>
						</li>
					);
				})}
			</ul>
		</nav>
	);
}

/** The "?" button on the header band and the sheet it opens: how the part
    of the panel on this page works, as a figure and a short caption, and
    the other topics to switch to. */
export function HelpDrawer() {
	const pathname = usePathname();
	const pageTopic = topicForPath(pathname);
	const [open, setOpen] = useState(false);
	const [picked, setPicked] = useState<string | null>(null);
	const [announcement, setAnnouncement] = useState("");
	const popupRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const topic = (picked ? helpTopic(picked) : undefined) ?? pageTopic;
	const others = HELP_TOPICS.filter((item) => item.slug !== topic?.slug);

	// The figure's frame is the first tabbable element, and focus inside it
	// would keep Escape from reaching the sheet; focus starts on Close.
	const closeButton = () =>
		popupRef.current?.querySelector<HTMLElement>('[data-slot="sheet-close"]') ??
		true;

	const pick = (slug: string) => {
		// The pressed item leaves the list: move focus before it goes, so it
		// is not lost, and say which topic is showing now.
		const target = closeButton();
		if (target !== true) target.focus();
		setPicked(slug);
		setAnnouncement(`Showing ${helpTopic(slug)?.title ?? "help"}`);
		bodyRef.current?.scrollTo({ top: 0 });
	};

	return (
		<Sheet
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) {
					setPicked(null);
					setAnnouncement("");
				}
			}}
		>
			<SheetTrigger
				render={
					<HeaderButton
						tooltip="Help"
						aria-label={pageTopic ? `Help: ${pageTopic.title}` : "Help topics"}
					/>
				}
			>
				<HelpIcon />
			</SheetTrigger>
			<SheetContent
				side="right"
				ref={popupRef}
				initialFocus={closeButton}
				className={cn(
					"gap-0 p-0",
					"data-[side=right]:w-full data-[side=right]:max-w-none data-[side=right]:sm:w-[420px] data-[side=right]:sm:max-w-[420px]",
				)}
			>
				<SheetHeader className="border-border border-b px-4 py-3 pr-12">
					<SheetTitle>{topic ? topic.title : "Help"}</SheetTitle>
					<SheetDescription>
						{topic
							? "How this part of Panara Cloud works."
							: "Pick a topic to see how it works."}
					</SheetDescription>
					<p aria-live="polite" className="sr-only">
						{announcement}
					</p>
				</SheetHeader>
				<div
					ref={bodyRef}
					className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain"
				>
					{topic ? (
						<>
							<HelpFigureFrame topic={topic} />
							<p className="px-4 pb-4 text-pretty text-sm leading-relaxed">
								{topic.caption}
							</p>
						</>
					) : null}
					<div className={cn(topic && "border-border border-t")}>
						<TopicList
							topics={others}
							pageSlug={pageTopic?.slug}
							onPick={pick}
							label={topic ? "Other topics" : "Topics"}
						/>
					</div>
				</div>
			</SheetContent>
		</Sheet>
	);
}
