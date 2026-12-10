"use client";

import { useState } from "react";
import type { Control, FieldPath, FieldValues } from "react-hook-form";
import type { CacheType } from "@/components/dashboard/database/backups/use-compose-services";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FormControl } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { FieldBlock } from "@/components/ui-kit/form";
import {
	LoadCachedIcon,
	LoadFromSourceIcon,
	LoadIcon,
	PickFromListIcon,
	TypeManuallyIcon,
} from "@/components/ui-kit/form-icons";

/** Which service of a compose stack something is about. The names come
    from the stack's last deploy; the menu beside the list reads them again
    from there or from the source, and `allowManual` lets a name be typed
    when the stack can't be read. */
export function ComposeServiceField<
	T extends FieldValues,
	N extends FieldPath<T>,
>({
	control,
	name,
	label = "Service",
	services,
	loading,
	error,
	onLoad,
	allowManual = false,
}: {
	control: Control<T>;
	name: N;
	label?: string;
	services: string[] | undefined;
	loading: boolean;
	error: string | null;
	onLoad: (from: CacheType) => void;
	allowManual?: boolean;
}) {
	const [manual, setManual] = useState(false);
	const empty = !loading && (services?.length ?? 0) === 0;
	const hint = error ? (
		<span className="text-destructive">
			Couldn't load the stack's services. {error}
		</span>
	) : loading ? (
		"Reading the stack's services…"
	) : manual ? (
		"The service's name in the compose file."
	) : empty ? (
		"No services listed yet. Load them with the button beside the list."
	) : undefined;

	return (
		<FieldBlock
			control={control}
			name={name}
			label={label}
			hint={hint}
			wrapControl={false}
			addon={(field) =>
				manual ? (
					<Button
						type="button"
						variant="outline"
						size="icon-lg"
						aria-label="Choose from the list"
						onClick={() => setManual(false)}
					>
						<PickFromListIcon />
					</Button>
				) : (
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="outline"
									size="icon-lg"
									aria-label="Load the services"
									isLoading={loading}
								/>
							}
						>
							<LoadIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="min-w-64">
							<DropdownMenuItem onClick={() => onLoad("cache")}>
								<LoadCachedIcon />
								Read from the last deploy
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => onLoad("fetch")}>
								<LoadFromSourceIcon />
								Fetch from the source
							</DropdownMenuItem>
							{allowManual ? (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										onClick={() => {
											setManual(true);
											field.onChange("");
										}}
									>
										<TypeManuallyIcon />
										Type the name instead
									</DropdownMenuItem>
								</>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				)
			}
		>
			{(field, state) =>
				manual ? (
					<FormControl>
						<Input
							{...field}
							value={field.value ?? ""}
							placeholder="web"
							autoComplete="off"
							spellCheck={false}
							className="font-mono text-[13px] md:text-[13px]"
						/>
					</FormControl>
				) : (
					<Select
						names="service"
						value={field.value || null}
						onValueChange={(value) => field.onChange(value ?? "")}
					>
						<FormControl>
							<SelectTrigger
								ref={field.ref}
								onBlur={field.onBlur}
								aria-invalid={!!state.error}
								className="w-full"
							>
								<SelectValue
									placeholder={
										loading ? "Loading services…" : "Choose a service"
									}
								/>
							</SelectTrigger>
						</FormControl>
						<SelectContent>
							{(services ?? []).map((service) => (
								<SelectItem key={service} value={service}>
									{service}
								</SelectItem>
							))}
							{empty ? (
								<SelectItem value="__none" disabled>
									No services yet
								</SelectItem>
							) : null}
						</SelectContent>
					</Select>
				)
			}
		</FieldBlock>
	);
}
