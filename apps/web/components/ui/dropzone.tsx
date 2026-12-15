"use client";

import React, { type ChangeEvent, useRef } from "react";
import { FolderIcon } from "@/components/glyphs";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface DropzoneProps
	extends Omit<
		React.InputHTMLAttributes<HTMLInputElement>,
		"value" | "onChange"
	> {
	classNameWrapper?: string;
	classNameContent?: string;
	className?: string;
	dropMessage: string;
	onChange: (acceptedFiles: FileList | null) => void;
}

export const Dropzone = React.forwardRef<HTMLDivElement, DropzoneProps>(
	(
		{
			className,
			classNameWrapper,
			classNameContent,
			dropMessage,
			onChange,
			...props
		},
		ref,
	) => {
		const inputRef = useRef<HTMLInputElement | null>(null);
		// Function to handle drag over event
		const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
			e.preventDefault();
			e.stopPropagation();
			onChange(null);
		};

		// Function to handle drop event
		const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
			e.preventDefault();
			e.stopPropagation();
			const { files } = e.dataTransfer;
			if (inputRef.current) {
				inputRef.current.files = files;
				onChange(files);
			}
		};

		// Function to simulate a click on the file input element
		const handleButtonClick = () => {
			if (inputRef.current) {
				inputRef.current.click();
			}
		};
		return (
			<Card
				ref={ref}
				className={cn(
					"border border-dashed border-border-strong bg-muted/30 bg-none shadow-none hover:cursor-pointer hover:border-faint-foreground",
					classNameWrapper,
				)}
			>
				<CardContent
					className={cn(
						"flex flex-col items-center justify-center space-y-2 px-2 py-4 text-xs h-96",
						classNameContent,
					)}
					onDragOver={handleDragOver}
					onDrop={handleDrop}
					onClick={handleButtonClick}
				>
					<div className="flex flex-col items-center justify-center text-muted-foreground">
						<FolderIcon className="size-6 text-muted-foreground" />
						<span className="font-medium text-xl text-center">
							{dropMessage}
						</span>
						<Input
							{...props}
							value={undefined}
							ref={inputRef}
							type="file"
							className={cn("hidden", className)}
							onChange={(e: ChangeEvent<HTMLInputElement>) => {
								onChange(e.target.files);
								e.target.value = "";
							}}
						/>
					</div>
				</CardContent>
			</Card>
		);
	},
);
