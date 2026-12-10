"use client";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { cn } from "cn";
import * as React from "react";
import { OptionIcon } from "@/components/ui/option-icon";
import { optionMarks } from "@/lib/option-icons";

export type Choice<Value extends string> = {
	value: Value;
	label: string;
	/** A logo of its own, for a brand `lib/option-icons` has no mark for. */
	icon?: React.ComponentType<{ className?: string }>;
};

/** A choice of two to five kinds (a database engine, a certificate source)
    shown all at once instead of behind a select: one row of options, each
    with the mark of its label, the chosen one a neutral raised grey. Arrow
    keys move between them. More than five, or names people typed, belong in
    a `Select`. */
export function ChoicePicker<Value extends string>({
	value,
	onValueChange,
	options,
	disabled,
	invalid,
	ref,
	className,
	...props
}: {
	value: Value | "";
	onValueChange: (value: Value) => void;
	options: readonly Choice<Value>[];
	disabled?: boolean;
	invalid?: boolean;
	/** Gets `focus()`, which focuses the chosen option or the first one. */
	ref?: React.Ref<{ focus: () => void }>;
	className?: string;
	id?: string;
	"aria-labelledby"?: string;
	"aria-describedby"?: string;
	"aria-label"?: string;
}) {
	const root = React.useRef<HTMLDivElement>(null);
	React.useImperativeHandle(ref, () => ({
		focus: () => {
			const radios =
				root.current?.querySelectorAll<HTMLElement>('[role="radio"]');
			if (!radios?.length) return;
			const checked = Array.from(radios).find(
				(radio) => radio.getAttribute("aria-checked") === "true",
			);
			(checked ?? radios[0]).focus();
		},
	}));
	const marks = optionMarks(options.map((option) => option.label));
	return (
		<RadioGroupPrimitive
			ref={root}
			value={value || null}
			onValueChange={(next) => onValueChange(next as Value)}
			disabled={disabled}
			aria-invalid={invalid || undefined}
			data-slot="choice-picker"
			className={cn("grid grid-cols-2 gap-2 sm:flex sm:flex-wrap", className)}
			{...props}
		>
			{options.map((option, index) => {
				const mark = marks?.[index];
				return (
					<RadioPrimitive.Root
						key={option.value}
						value={option.value}
						className={cn(
							// On a phone the chips are two columns; a long name takes a
							// second line there instead of being cut.
							"inline-flex min-h-control min-w-0 items-center gap-2 rounded-lg border border-input bg-field px-3 py-1.5 text-left text-muted-foreground text-sm leading-tight outline-none transition-[background-color,border-color,color] sm:h-control sm:py-0",
							"hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20",
							"data-checked:border-foreground/50 data-checked:bg-selected data-checked:font-medium data-checked:text-foreground",
							"data-disabled:cursor-not-allowed data-disabled:opacity-60",
							invalid && "border-destructive",
						)}
					>
						{option.icon ? (
							<option.icon aria-hidden className="size-4 shrink-0" />
						) : mark ? (
							<OptionIcon mark={mark} />
						) : null}
						<span className="line-clamp-2 min-w-0 sm:line-clamp-none sm:truncate">
							{option.label}
						</span>
					</RadioPrimitive.Root>
				);
			})}
		</RadioGroupPrimitive>
	);
}
