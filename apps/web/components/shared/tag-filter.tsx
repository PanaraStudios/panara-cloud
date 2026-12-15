"use client";

import { ChevronDownIcon } from "@/components/glyphs";
import { type Tag, TagMenu } from "@/components/shared/tag-menu";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { selectTriggerClassName } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** "Tags  All ▾": the list filter for tags. It looks and reads like the
    other filters (`FilterSelect`), but takes several values. */
export function TagFilter({
	tags,
	selectedTags,
	onTagsChange,
	counts,
	className,
}: {
	tags: Tag[];
	selectedTags: string[];
	onTagsChange: (tagIds: string[]) => void;
	/** How many rows of the list carry each tag, by tag id. */
	counts?: Record<string, number>;
	className?: string;
}) {
	const chosen = tags.filter((tag) => selectedTags.includes(tag.id));
	const value =
		chosen.length === 0
			? "All"
			: chosen.length === 1
				? chosen[0]?.name
				: `${chosen.length} tags`;
	return (
		<Popover>
			<PopoverTrigger
				aria-label="Tags"
				data-size="default"
				className={cn(selectTriggerClassName, "max-w-64", className)}
			>
				<span className="text-muted-foreground">Tags</span>
				<span className="truncate font-medium">{value}</span>
				<ChevronDownIcon className="text-muted-foreground" />
			</PopoverTrigger>
			<PopoverContent className="w-64 p-0" align="start">
				<TagMenu
					tags={tags}
					selectedTags={selectedTags}
					onTagsChange={onTagsChange}
					counts={counts}
				/>
			</PopoverContent>
		</Popover>
	);
}
