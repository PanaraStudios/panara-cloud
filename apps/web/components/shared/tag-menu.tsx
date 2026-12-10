"use client";

import { useState } from "react";
import { HandleTag } from "@/components/dashboard/settings/tags/handle-tag";
import { AddIcon, CheckIcon, ClearIcon } from "@/components/glyphs";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";

export interface Tag {
	id: string;
	name: string;
	color?: string;
}

/* An action under the list: an icon and a word, as quiet as a menu row. */
const footerAction =
	"flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

/** The list both tag dropdowns open (the Projects filter and a project's
    Tags field): a search row, the tags as check rows with their colour, and
    the actions on one line under a hairline. Typing a name no tag has turns
    "New tag" into creating that name. */
export function TagMenu({
	tags,
	selectedTags,
	onTagsChange,
	counts,
	selectCreated = false,
}: {
	tags: Tag[];
	selectedTags: string[];
	onTagsChange: (tagIds: string[]) => void;
	/** How many rows of the list behind the menu carry each tag, by tag id. */
	counts?: Record<string, number>;
	/** A tag made from this menu is chosen at once. */
	selectCreated?: boolean;
}) {
	const [search, setSearch] = useState("");
	// The list marks its first row as soon as it opens, which reads as a
	// chosen tag. The mark waits for the pointer or a key.
	const [armed, setArmed] = useState(false);
	const arm = () => setArmed(true);

	const toggle = (tagId: string) =>
		onTagsChange(
			selectedTags.includes(tagId)
				? selectedTags.filter((id) => id !== tagId)
				: [...selectedTags, tagId],
		);

	const typed = search.trim();
	const typedIsNew =
		typed.length > 0 &&
		!tags.some((tag) => tag.name.toLowerCase() === typed.toLowerCase());

	return (
		<Command
			className="group/tag-menu"
			// A tag is found by a part of its name, not by scattered letters.
			filter={(name, typedText) =>
				name.toLowerCase().includes(typedText.trim().toLowerCase()) ? 1 : 0
			}
			data-armed={armed || undefined}
			onKeyDown={arm}
			onPointerMove={arm}
		>
			{tags.length > 0 ? (
				<CommandInput
					placeholder="Search tags"
					value={search}
					onValueChange={setSearch}
				/>
			) : null}
			{tags.length === 0 ? (
				<div className="flex flex-col gap-0.5 px-2 py-3">
					<p className="font-medium text-sm">No tags yet</p>
					<p className="text-muted-foreground text-xs">
						A tag groups projects, so the list can be filtered by it.
					</p>
				</div>
			) : (
				<CommandList className="max-h-64">
					<CommandEmpty className="px-2 py-3 text-left text-muted-foreground">
						No tag is called “{typed}”.
					</CommandEmpty>
					<CommandGroup className="p-0">
						{tags.map((tag) => {
							const checked = selectedTags.includes(tag.id);
							return (
								<CommandItem
									key={tag.id}
									value={tag.name}
									autoIcon={false}
									data-checked={checked}
									aria-checked={checked}
									onSelect={() => toggle(tag.id)}
									className="h-8 gap-2.5 rounded-md py-0 *:[svg]:hidden data-selected:bg-transparent group-data-armed/tag-menu:data-selected:bg-muted"
								>
									<span
										aria-hidden
										className={cn(
											"flex size-4 shrink-0 items-center justify-center rounded-sm border border-input bg-surface text-transparent",
											checked &&
												"border-primary bg-primary text-primary-foreground",
										)}
									>
										<CheckIcon className="size-3.5!" />
									</span>
									<span
										aria-hidden
										className="size-2.5 shrink-0 rounded-full bg-faint-foreground"
										style={
											tag.color ? { backgroundColor: tag.color } : undefined
										}
									/>
									<span className="min-w-0 flex-1 truncate">{tag.name}</span>
									{counts ? (
										<span className="shrink-0 text-faint-foreground text-xs tabular-nums">
											{counts[tag.id] ?? 0}
										</span>
									) : null}
								</CommandItem>
							);
						})}
					</CommandGroup>
				</CommandList>
			)}
			<div className="-mx-1 -mb-1 mt-1 flex items-center gap-1 border-border border-t p-1">
				<HandleTag
					defaultName={typedIsNew ? typed : undefined}
					trigger={
						<button
							type="button"
							className={cn(footerAction, "min-w-0 flex-1")}
						>
							<AddIcon />
							<span className="truncate">
								{typedIsNew ? `Create “${typed}”` : "New tag"}
							</span>
						</button>
					}
					onCreated={(tagId) => {
						setSearch("");
						if (selectCreated && !selectedTags.includes(tagId)) {
							onTagsChange([...selectedTags, tagId]);
						}
					}}
				/>
				{selectedTags.length > 0 ? (
					<button
						type="button"
						className={cn(footerAction, "shrink-0 text-muted-foreground")}
						onClick={() => onTagsChange([])}
					>
						<ClearIcon />
						Clear
					</button>
				) : null}
			</div>
		</Command>
	);
}
