"use client";

import { useMemo } from "react";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** One choice out of many with fields under it (where the code comes from,
    what builds it): a dropdown, each option with its own mark. A row of
    pills this long wraps or squeezes; `FilterPills` is for two to four
    short choices. */
export function ChoiceSelect<T extends string>({
	value,
	onValueChange,
	items,
	"aria-label": ariaLabel,
	disabled,
	className,
}: {
	value: T;
	onValueChange: (value: T) => void;
	items: readonly { value: T; label: string; icon?: React.ReactNode }[];
	"aria-label": string;
	disabled?: boolean;
	className?: string;
}) {
	const labels = useMemo(
		() =>
			items.map((item) => ({
				value: item.value,
				label: (
					<>
						{item.icon}
						{item.label}
					</>
				),
			})),
		[items],
	);
	return (
		<Select
			value={value}
			onValueChange={onValueChange}
			items={labels}
			autoIcon={false}
			disabled={disabled}
		>
			<SelectTrigger
				aria-label={ariaLabel}
				className={cn("w-full sm:w-72", className)}
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value} autoIcon={false}>
						{item.icon}
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
