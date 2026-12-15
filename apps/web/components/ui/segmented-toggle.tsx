"use client";

import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { IconType } from "@/components/glyphs";
import { OptionIcon } from "@/components/ui/option-icon";
import { optionMarks } from "@/lib/option-icons";
import { cn } from "@/lib/utils";

export type SegmentedItem<T extends string> = {
	value: T;
	label: string;
	icon?: IconType;
};

/* An option's height and type; the track adds 2px above and below, which
   makes it as tall as the button of the same size (28, 32 and 36px). */
const SIZES = {
	sm: "h-6 min-w-6 gap-1.5 px-2 text-[13px] [&_svg:not([class*='size-'])]:size-3.5",
	default: "h-7 min-w-7 gap-1.5 px-2.5 text-sm",
	lg: "h-8 min-w-8 gap-2 px-3 text-sm",
} as const;

/** A choice between two or three short options, shown as one track with the
    chosen option raised on it (the account menu's theme switch is the same
    shape). Base UI models the value as an array, so this keeps the array
    plumbing in one place. An item with an `icon` shows the icon alone; the
    others get the mark of their label ("Member", "Admin"). Longer or more
    numerous options belong in a `ChoicePicker` or a `Select`. */
export function SegmentedToggle<T extends string>({
	value,
	onValueChange,
	items,
	size = "default",
	stretch = false,
	className,
	"aria-label": ariaLabel,
	testIdPrefix,
}: {
	value: T;
	onValueChange: (value: T) => void;
	items: readonly SegmentedItem<T>[];
	/** The track is as tall as the button of that size: `sm` 28px, `default`
	    32px, `lg` 36px (a field's height, for a control in a row of fields). */
	size?: keyof typeof SIZES;
	/** Each option takes an equal share of the full width. Off, the track is
	    only as wide as its options need. */
	stretch?: boolean;
	className?: string;
	"aria-label": string;
	testIdPrefix?: string;
}) {
	const marks = optionMarks(
		items.map((item) => (item.icon ? undefined : item.label)),
	);
	return (
		<ToggleGroup
			data-slot="segmented-toggle"
			aria-label={ariaLabel}
			value={[value]}
			onValueChange={(next) => {
				const selected = next[0] as T | undefined;
				if (selected) onValueChange(selected);
			}}
			/* Dark: the track sinks like a field, so the chosen option, in the
         surface's own colour, still reads as raised. */
			className={cn(
				"flex max-w-full items-center gap-0.5 rounded-lg bg-muted p-0.5 dark:bg-field",
				stretch ? "w-full" : "w-fit",
				className,
			)}
		>
			{items.map((item, index) => {
				const Icon = item.icon;
				const mark = marks?.[index];
				return (
					<Toggle
						key={item.value}
						value={item.value}
						aria-label={item.label}
						title={Icon ? item.label : undefined}
						data-testid={
							testIdPrefix ? `${testIdPrefix}-${item.value}` : undefined
						}
						className={cn(
							"inline-flex items-center justify-center whitespace-nowrap rounded-[calc(var(--radius-lg)-2px)] border border-transparent text-muted-foreground outline-none transition-colors",
							"hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1 disabled:pointer-events-none disabled:opacity-45",
							"aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-card dark:aria-pressed:border-border",
							"[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
							SIZES[size],
							stretch ? "min-w-0 flex-1" : !Icon && "min-w-24",
						)}
					>
						{Icon ? (
							<Icon />
						) : (
							<>
								{mark ? <OptionIcon compact mark={mark} /> : null}
								<span className="truncate">{item.label}</span>
							</>
						)}
					</Toggle>
				);
			})}
		</ToggleGroup>
	);
}
