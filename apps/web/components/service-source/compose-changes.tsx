"use client";

import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useService } from "@/components/service/service-context";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import {
	changedLineCount,
	type DiffLine,
	diffLines,
	foldUnchanged,
} from "@/lib/line-diff";
import { serviceTarget } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { cn } from "@/lib/utils";

const FILE_EVENT = "config.composeFile";

const formatDeployedAt = (at: number) =>
	new Date(at).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});

export const discardLabel = (count: number) =>
	count === 1 ? "Discard change" : "Discard changes";

function useDeployedFile(composeId: string | undefined, open: boolean) {
	return useQuery(
		api.compose.deployedFile.get,
		open && composeId ? { composeId: composeId as Id<"compose"> } : "skip",
	);
}

/** The saved and the deployed compose file of a service written in the
    panel, compared line by line, and the ways to deploy or discard what
    changed. A repository's compose file has neither. */
export function useComposeFileChanges() {
	const { service, pending } = useService();
	const permissions = usePermissions();
	const raw =
		service.family === "compose" && service.compose?.sourceType === "raw";
	const events = pending?.events ?? [];
	const fileEvents = raw
		? events.filter((event) => event.type === FILE_EVENT)
		: [];
	const discardable = fileEvents.filter((event) => event.discardable);
	const canEdit = permissions.service.create;
	const [viewing, setViewing] = useState(false);
	const [confirming, setConfirming] = useState(false);
	return {
		/** A saved compose file change is waiting for a deploy. */
		hasFileChanges: fileEvents.length > 0,
		/** How many pending changes a discard puts back; 0 when it can't. */
		discardCount: canEdit ? discardable.length : 0,
		/** Every pending change of the service can be discarded. */
		discardsAll:
			canEdit &&
			events.length > 0 &&
			!pending?.hasMore &&
			events.every((event) => event.discardable),
		view: () => setViewing(true),
		discard: () => setConfirming(true),
		dialogs: raw ? (
			<>
				<ComposeDiffDialog
					open={viewing}
					onOpenChange={setViewing}
					discardCount={canEdit ? discardable.length : 0}
					onDiscard={() => setConfirming(true)}
				/>
				<DiscardConfirm
					open={confirming}
					onOpenChange={setConfirming}
					count={discardable.length}
					onDone={() => setViewing(false)}
				/>
			</>
		) : null,
	};
}

function DiscardConfirm({
	open,
	onOpenChange,
	count,
	onDone,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	count: number;
	onDone: () => void;
}) {
	const { service } = useService();
	const discardPending = useMutation(api.serviceEvents.discardPending);
	const file = useDeployedFile(service.id, open);
	const lines = useMemo(
		() =>
			file?.state === "known"
				? changedLineCount(diffLines(file.deployed, file.saved))
				: null,
		[file],
	);
	const description =
		file?.state === "known"
			? `The compose file goes back to the version deployed on ${formatDeployedAt(file.deployedAt)}. ${lines} ${lines === 1 ? "line changes" : "lines change"}.`
			: "The compose file goes back to the deployed version.";
	return (
		<ConfirmDialog
			open={open}
			onOpenChange={onOpenChange}
			title={`${discardLabel(count)}?`}
			description={description}
			confirmLabel={discardLabel(count)}
			onConfirm={async () => {
				const result = await discardPending({
					target: serviceTarget(service.kind, service.id),
					types: [FILE_EVENT],
				});
				if (result.discarded.length === 0) {
					throw new Error("The deployed version is not known any more.");
				}
				toast.success("Discarded. The compose file is the deployed one again.");
				onDone();
			}}
		/>
	);
}

function ComposeDiffDialog({
	open,
	onOpenChange,
	discardCount,
	onDiscard,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	discardCount: number;
	onDiscard: () => void;
}) {
	const { service, pending, actions } = useService();
	const permissions = usePermissions();
	const applyPending = useMutation(api.serviceEvents.applyPending);
	const [deploying, setDeploying] = useState(false);
	const file = useDeployedFile(service.id, open);
	const count = pending?.count ?? 0;

	const deploy = async () => {
		setDeploying(true);
		try {
			await applyPending({ target: serviceTarget(service.kind, service.id) });
			toast.success("Deploy started");
			onOpenChange(false);
		} catch (error) {
			toast.error(errorMessage(error));
		} finally {
			setDeploying(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>Compose file changes</DialogTitle>
					<DialogDescription>
						{file?.state === "known"
							? `The saved file compared with the version deployed on ${formatDeployedAt(file.deployedAt)}. Edits you have not saved are not included.`
							: "The saved file compared with the deployed one. Edits you have not saved are not included."}
					</DialogDescription>
				</DialogHeader>
				{file === undefined ? (
					<Skeleton className="h-48 w-full" />
				) : file.state === "known" ? (
					<DiffView before={file.deployed} after={file.saved} />
				) : (
					<p className="rounded-md border border-border px-3 py-2.5 text-sm">
						{file.state === "unknown"
							? "The deployed version is unknown for deploys made before 0.2.2. The next deploy keeps a copy, so changes made after it can be compared and discarded."
							: "This compose file comes from the repository, so there is nothing to compare here."}
					</p>
				)}
				<DialogFooter>
					{discardCount > 0 && file?.state === "known" ? (
						<Button variant="outline" onClick={onDiscard}>
							{discardLabel(discardCount)}
						</Button>
					) : null}
					{permissions.deployment.create && count > 0 ? (
						<Button
							isLoading={deploying}
							disabledReason={actions.deploy.reason}
							onClick={() => void deploy()}
						>
							{`Deploy ${count}${pending?.hasMore ? "+" : ""} ${count === 1 ? "change" : "changes"}`}
						</Button>
					) : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

const ROW_TONE: Record<DiffLine["kind"], string> = {
	same: "",
	removed: "bg-destructive/10",
	added: "bg-success/10",
};

const SIGN: Record<DiffLine["kind"], string> = {
	same: " ",
	removed: "−",
	added: "+",
};

const SIGN_TONE: Record<DiffLine["kind"], string> = {
	same: "",
	removed: "text-destructive",
	added: "text-success",
};

function Row({ line }: { line: DiffLine }) {
	return (
		<div className={cn("flex", ROW_TONE[line.kind])}>
			<span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">
				{"oldNo" in line ? line.oldNo : ""}
			</span>
			<span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">
				{"newNo" in line ? line.newNo : ""}
			</span>
			<span
				className={cn(
					"w-5 shrink-0 select-none text-center",
					SIGN_TONE[line.kind],
				)}
			>
				{SIGN[line.kind]}
				<span className="sr-only">
					{line.kind === "removed"
						? "Removed:"
						: line.kind === "added"
							? "Added:"
							: ""}
				</span>
			</span>
			<span className="whitespace-pre pr-3">{line.text || " "}</span>
		</div>
	);
}

/** A unified line diff: removed lines marked "−" on red, added "+" on
    green, both line numbers, unchanged stretches folded until opened. */
function DiffView({ before, after }: { before: string; after: string }) {
	const lines = useMemo(() => diffLines(before, after), [before, after]);
	const blocks = useMemo(() => foldUnchanged(lines), [lines]);
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	const changed = changedLineCount(lines);
	const removed = lines.filter((line) => line.kind === "removed").length;
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<p className="text-muted-foreground text-sm">
				{changed === 0 ? (
					"The saved file is the deployed one."
				) : (
					<>
						<span className="text-destructive">{removed} removed</span>
						{" · "}
						<span className="text-success">{changed - removed} added</span>
					</>
				)}
			</p>
			<div className="max-h-[60vh] overflow-auto rounded-md border border-border font-mono text-xs leading-5">
				<div className="w-max min-w-full py-1">
					{blocks.map((block, index) =>
						block.type === "lines" || opened.has(block.id) ? (
							block.lines.map((line) => (
								<Row
									key={`${line.kind}:${"oldNo" in line ? line.oldNo : ""}:${"newNo" in line ? line.newNo : ""}`}
									line={line}
								/>
							))
						) : (
							<div
								key={`fold:${block.id}`}
								className={cn(
									"border-border border-dashed px-1",
									index > 0 && "border-t",
									index < blocks.length - 1 && "border-b",
								)}
							>
								<Button
									type="button"
									variant="ghost"
									size="xs"
									className="font-sans text-muted-foreground"
									onClick={() =>
										setOpened((current) => new Set(current).add(block.id))
									}
								>
									{`Show ${block.lines.length} unchanged lines`}
								</Button>
							</div>
						),
					)}
				</div>
			</div>
		</div>
	);
}
