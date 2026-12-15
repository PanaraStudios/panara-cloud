"use client";

import { CloseIcon } from "@/components/glyphs";
import { cn } from "@/lib/utils";

/** A tag as a small chip: its colour as a dot, its name in the text colour,
    one hairline. The colour never tints the chip, so every tag reads the same
    in light and dark. With `onRemove` the chip ends in a small remove button. */
export function TagBadge({
	name,
	color,
	onRemove,
	disabled,
	className,
}: {
	name: string;
	color?: string | null;
	onRemove?: () => void;
	disabled?: boolean;
	className?: string;
}) {
	return (
		<span
			data-slot="tag-badge"
			className={cn(
				"inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-border bg-surface pr-2 pl-1.5 font-medium text-foreground text-xs",
				onRemove && "pr-0.5",
				className,
			)}
		>
			<span
				aria-hidden
				className="size-2 shrink-0 rounded-full bg-faint-foreground"
				style={color ? { backgroundColor: color } : undefined}
			/>
			<span className="min-w-0 truncate">{name}</span>
			{onRemove ? (
				<button
					type="button"
					aria-label={`Remove ${name}`}
					disabled={disabled}
					onClick={(event) => {
						event.stopPropagation();
						onRemove();
					}}
					onKeyDown={(event) => event.stopPropagation()}
					className="flex size-4.5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none"
				>
					<CloseIcon className="size-3" />
				</button>
			) : null}
		</span>
	);
}
