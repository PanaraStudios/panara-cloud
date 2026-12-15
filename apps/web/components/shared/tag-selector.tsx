"use client";

import * as React from "react";
import { SelectorIcon } from "@/components/glyphs";
import { TagBadge } from "@/components/shared/tag-badge";
import { type Tag, TagMenu } from "@/components/shared/tag-menu";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { selectTriggerClassName } from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface TagSelectorProps {
	tags: Tag[];
	selectedTags: string[];
	onTagsChange: (tagIds: string[]) => void;
	placeholder?: string;
	className?: string;
	disabled?: boolean;
}

export function TagSelector({
	tags,
	selectedTags,
	onTagsChange,
	placeholder = "Select tags...",
	className,
	disabled = false,
}: TagSelectorProps) {
	const [open, setOpen] = React.useState(false);

	const selectedTagObjects = tags.filter((tag) =>
		selectedTags.includes(tag.id),
	);

	return (
		<div className={cn("w-full", className)}>
			<Popover open={open} onOpenChange={setOpen}>
				{/* Not a button: the chips inside it have their own remove buttons. */}
				<PopoverTrigger
					nativeButton={false}
					disabled={disabled}
					render={
						<div
							aria-label="Tags"
							className={cn(
								selectTriggerClassName,
								"h-auto min-h-control w-full cursor-default whitespace-normal py-1 pl-1.5",
								disabled && "cursor-not-allowed opacity-45",
							)}
						/>
					}
				>
					<div className="flex min-w-0 flex-1 flex-wrap gap-1">
						{selectedTagObjects.length > 0 ? (
							selectedTagObjects.map((tag) => (
								<TagBadge
									key={tag.id}
									name={tag.name}
									color={tag.color}
									disabled={disabled}
									onRemove={() =>
										onTagsChange(selectedTags.filter((id) => id !== tag.id))
									}
								/>
							))
						) : (
							<span className="pl-1 text-faint-foreground">{placeholder}</span>
						)}
					</div>
					<SelectorIcon className="text-muted-foreground" />
				</PopoverTrigger>
				<PopoverContent
					className="w-(--anchor-width) min-w-56 p-0"
					align="start"
				>
					<TagMenu
						tags={tags}
						selectedTags={selectedTags}
						onTagsChange={onTagsChange}
						selectCreated
					/>
				</PopoverContent>
			</Popover>
		</div>
	);
}
