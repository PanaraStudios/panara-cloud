"use client";

import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface Props {
	status:
		| "running"
		| "error"
		| "done"
		| "idle"
		| "cancelled"
		| undefined
		| null;
	className?: string;
}

const STATUS_LABEL = {
	idle: "Idle",
	error: "Error",
	done: "Done",
	running: "Running",
	cancelled: "Cancelled",
} as const;

export const StatusTooltip = ({ status, className }: Props) => {
	return (
		<TooltipProvider delay={0}>
			<Tooltip>
				<TooltipTrigger
					aria-label={status ? STATUS_LABEL[status] : undefined}
					className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					{status === "idle" && (
						<div
							className={cn(
								"size-3.5 rounded-full bg-muted-foreground/60",
								className,
							)}
						/>
					)}
					{status === "error" && (
						<div
							className={cn("size-3.5 rounded-full bg-destructive", className)}
						/>
					)}
					{status === "done" && (
						<div
							className={cn("size-3.5 rounded-full bg-success", className)}
						/>
					)}
					{status === "cancelled" && (
						<div
							className={cn(
								"size-3.5 rounded-full bg-muted-foreground",
								className,
							)}
						/>
					)}
					{status === "running" && (
						<div className={cn("size-3.5 rounded-full bg-info", className)} />
					)}
				</TooltipTrigger>
				<TooltipContent align="center">
					<span>{status ? STATUS_LABEL[status] : null}</span>
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
};
