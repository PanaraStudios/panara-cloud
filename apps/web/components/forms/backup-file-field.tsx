"use client";

import copy from "copy-to-clipboard";
import debounce from "lodash/debounce";
import { useMemo, useState } from "react";
import type { FieldPath, FieldValues } from "react-hook-form";
import { toast } from "sonner";
import {
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	FolderIcon,
} from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { FormControl } from "@/components/ui/form";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { FieldBlock } from "@/components/ui-kit/form";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";

type FieldProps<T extends FieldValues, N extends FieldPath<T>> = Omit<
	React.ComponentProps<typeof FieldBlock<T, N>>,
	"children" | "label"
> & { label?: string };

/** The S3 storage a backup is read from or written to. Says so, with a link,
    when there is none yet. */
export function StorageField<T extends FieldValues, N extends FieldPath<T>>({
	destinations,
	label = "S3 storage",
	hint,
	...props
}: FieldProps<T, N> & {
	destinations: readonly { _id: string; name: string }[] | undefined;
}) {
	return (
		<FieldBlock
			{...props}
			label={label}
			wrapControl={false}
			hint={
				destinations !== undefined && destinations.length === 0 ? (
					<>
						No S3 storage yet.{" "}
						<Link
							href="/settings/s3/new"
							className="font-medium text-link underline-offset-4 hover:underline"
						>
							Add S3 storage
						</Link>
					</>
				) : (
					hint
				)
			}
		>
			{(field, state) => (
				<Select
					names="storage"
					value={field.value || null}
					onValueChange={(value) => field.onChange(value ?? "")}
					disabled={destinations === undefined}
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
									destinations === undefined ? "Loading…" : "Choose S3 storage"
								}
							/>
						</SelectTrigger>
					</FormControl>
					<SelectContent>
						{(destinations ?? []).map((destination) => (
							<SelectItem key={destination._id} value={destination._id}>
								{destination.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
		</FieldBlock>
	);
}

export type BackupFileEntry = {
	Path: string;
	Size: number;
	IsDir: boolean;
	Hashes?: { MD5?: string };
};

export const formatBytes = (bytes: number): string => {
	if (bytes === 0) return "0 Bytes";
	const k = 1024;
	const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
	const i = Math.floor(Math.log(bytes) / Math.log(k));
	return `${Number.parseFloat((bytes / k ** i).toFixed(2))} ${sizes[i]}`;
};

/** A file in a bucket, found by typing its path: the list under the search
    box is the bucket's listing for what is typed (`onSearch` gets it after
    a pause), and a folder opens its files. A copy button sits beside a
    chosen file. */
export function BackupFileField<T extends FieldValues, N extends FieldPath<T>>({
	files,
	loading,
	onSearch,
	disabledReason,
	label = "Backup file",
	hint = "Type to search the bucket; choosing a folder lists its files.",
	...props
}: FieldProps<T, N> & {
	files: readonly BackupFileEntry[] | undefined;
	loading: boolean;
	/** The search after a pause, to list the bucket with. */
	onSearch: (search: string) => void;
	/** Why there is nothing to search yet ("Choose the S3 storage first"). */
	disabledReason?: string;
}) {
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const settle = useMemo(() => debounce(onSearch, 350), [onSearch]);
	const type = (value: string) => {
		setSearch(value);
		settle(value);
	};
	const list = files ?? [];
	return (
		<FieldBlock
			{...props}
			label={label}
			hint={disabledReason ?? hint}
			wrapControl={false}
			addon={(field) =>
				field.value ? (
					<Button
						type="button"
						variant="outline"
						size="icon-lg"
						aria-label="Copy the file's path"
						onClick={() => {
							copy(field.value);
							toast.success("Path copied");
						}}
					>
						<CopyIcon />
					</Button>
				) : (
					<></>
				)
			}
		>
			{(field, state) => (
				<Popover modal open={open} onOpenChange={setOpen}>
					<PopoverTrigger render={<FormControl />}>
						<Button
							ref={field.ref}
							type="button"
							variant="outline"
							autoIcon={false}
							disabled={!!disabledReason}
							aria-invalid={!!state.error}
							className={cn(
								"w-full justify-between font-normal",
								!field.value && "text-muted-foreground",
							)}
						>
							<span
								className={cn(
									"min-w-0 flex-1 truncate text-left",
									field.value && "font-mono text-[13px]",
								)}
							>
								{field.value || "Choose a file"}
							</span>
							<ChevronDownIcon className="ml-2 shrink-0 text-muted-foreground" />
						</Button>
					</PopoverTrigger>
					<PopoverContent className="w-[var(--anchor-width)] p-0" align="start">
						<Command shouldFilter={false}>
							<CommandInput
								placeholder="Search by path"
								value={search}
								onValueChange={type}
								className="h-9"
							/>
							<CommandList className="max-h-none">
								{loading ? (
									<p className="py-6 text-center text-sm">
										Reading the bucket…
									</p>
								) : list.length === 0 ? (
									<p className="py-6 text-center text-muted-foreground text-sm">
										{search
											? `No files match "${search}"`
											: "No backup files in this storage"}
									</p>
								) : (
									<ScrollArea className="h-64">
										<CommandGroup>
											{list.map((file) => (
												<CommandItem
													key={file.Path}
													value={file.Path}
													onSelect={() => {
														field.onChange(file.Path);
														const next = file.IsDir
															? `${file.Path}/`
															: file.Path;
														setSearch(next);
														settle.cancel();
														onSearch(next);
														if (!file.IsDir) setOpen(false);
													}}
												>
													<div className="flex w-full min-w-0 flex-col gap-1">
														<div className="flex w-full items-start gap-2">
															{file.IsDir ? (
																<FolderIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
															) : null}
															<span className="min-w-0 flex-1 break-all font-mono text-[13px]">
																{file.Path}
															</span>
															<CheckIcon
																className={cn(
																	"mt-0.5 size-4 shrink-0",
																	file.Path === field.value
																		? "opacity-100"
																		: "opacity-0",
																)}
															/>
														</div>
														<div className="flex flex-wrap items-center gap-x-4 text-muted-foreground text-xs">
															<span>{formatBytes(file.Size)}</span>
															{file.IsDir ? <span>Folder</span> : null}
															{file.Hashes?.MD5 ? (
																<span>MD5 {file.Hashes.MD5}</span>
															) : null}
														</div>
													</div>
												</CommandItem>
											))}
										</CommandGroup>
									</ScrollArea>
								)}
							</CommandList>
						</Command>
					</PopoverContent>
				</Popover>
			)}
		</FieldBlock>
	);
}
