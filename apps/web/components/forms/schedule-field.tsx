"use client";

import { useRef, useState } from "react";
import {
	type Control,
	type FieldPath,
	type FieldValues,
	useWatch,
} from "react-hook-form";
import {
	FormControl,
	FormField,
	FormItem,
	FormLabel,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { FieldNote } from "@/components/ui-kit/form";
import { CRON_PRESETS, cronHint, cronPreset } from "@/lib/cron";
import { cn } from "@/lib/utils";

/** When something runs: a preset, and the cron expression it stands for
    beside it, editable. The line under them says when it runs in words. */
export function ScheduleField<T extends FieldValues, N extends FieldPath<T>>({
	control,
	name,
	label = "Schedule",
	className,
}: {
	control: Control<T>;
	name: N;
	label?: string;
	className?: string;
}) {
	const value = (useWatch({ control, name }) as string | undefined) ?? "";
	// "Custom" with nothing typed yet is a choice the value can't hold.
	const [customChosen, setCustomChosen] = useState(false);
	const input = useRef<HTMLInputElement | null>(null);
	const preset = cronPreset(value) || (customChosen ? "custom" : "");

	return (
		<FormField
			control={control}
			name={name}
			render={({ field }) => (
				<FormItem
					className={cn(
						"col-span-full flex min-w-0 flex-col gap-2 space-y-0",
						className,
					)}
				>
					<FormLabel>{label}</FormLabel>
					<div className="@container/row min-w-0">
						<div className="grid min-w-0 gap-x-4 gap-y-2 @lg/row:grid-cols-2">
							<Select
								names="schedule"
								value={preset || null}
								onValueChange={(next) => {
									if (!next) return;
									setCustomChosen(next === "custom");
									if (next === "custom") {
										if (cronPreset(value) !== "custom") field.onChange("");
										requestAnimationFrame(() => input.current?.focus());
									} else {
										field.onChange(next);
									}
								}}
							>
								<SelectTrigger
									aria-label={`${label}: preset`}
									className="w-full"
								>
									<SelectValue placeholder="Pick a schedule" />
								</SelectTrigger>
								<SelectContent>
									{CRON_PRESETS.map((option) => (
										<SelectItem key={option.value} value={option.value}>
											{option.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<FormControl>
								<Input
									{...field}
									ref={(node) => {
										input.current = node;
										field.ref(node);
									}}
									value={field.value ?? ""}
									placeholder="0 3 * * *"
									autoComplete="off"
									spellCheck={false}
									className="font-mono text-[13px] md:text-[13px]"
								/>
							</FormControl>
						</div>
					</div>
					<FieldNote hint={cronHint(value)} />
				</FormItem>
			)}
		/>
	);
}
