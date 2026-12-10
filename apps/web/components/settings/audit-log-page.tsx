"use client";

import { api } from "@panara-cloud/backend/api";
import {
	useConvex,
	useConvexAuth,
	usePaginatedQuery,
	useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useId, useState } from "react";
import { toast } from "sonner";
import { FilterSelect, TwoLine } from "@/components/activity/activity-ui";
import {
	CloseIcon,
	DownloadIcon,
	HistoryIcon,
	LogsIcon,
} from "@/components/glyphs";
import { Toolbar } from "@/components/shared/list-toolbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableCell, TableRow } from "@/components/ui/table";
import {
	EmptyState,
	PageHeader,
	ResourceTable,
	Th,
} from "@/components/ui-kit/primitives";
import {
	AUDIT_ACTION_LABELS,
	type AuditRow,
	auditCsv,
	describeAuditEvent,
	outcomeLabel,
} from "@/lib/audit-events";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";
import { ListLoading, StatusDot } from "./form-kit";

const PAGE = 50;
const EXPORT_PAGE = 500;
const EXPORT_LIMIT = 20_000;

const ACTION_OPTIONS = Object.entries(AUDIT_ACTION_LABELS)
	.map(([value, { label }]) => ({ value, label }))
	.sort((a, b) => a.label.localeCompare(b.label));

const formatTime = (at: number) =>
	new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "medium",
	}).format(new Date(at));

// <input type="date"> values as the start and end of that local day.
const dayStart = (value: string) =>
	value ? new Date(`${value}T00:00:00`).getTime() : undefined;
const dayEnd = (value: string) =>
	value ? new Date(`${value}T23:59:59.999`).getTime() : undefined;

const OUTCOME_TONES = {
	success: "success",
	denied: "warning",
	failed: "destructive",
} as const;

export function AuditRows({ rows }: { rows: AuditRow[] }) {
	return (
		<ResourceTable
			headers={
				<>
					<Th className="w-52 @max-lg/table:w-28">When</Th>
					<Th>Event</Th>
					<Th className="w-28 @max-md/table:hidden">Outcome</Th>
				</>
			}
		>
			{rows.map((row, index) => (
				<TableRow key={`${row.at}-${index}`} data-testid="audit-row">
					<TableCell className="whitespace-nowrap text-muted-foreground tabular-nums @max-lg/table:whitespace-normal">
						{formatTime(row.at)}
					</TableCell>
					<TableCell className="max-w-0">
						<TwoLine
							primary={describeAuditEvent(row)}
							secondary={
								[
									row.actorEmail,
									row.ip ? `Reported IP ${row.ip}` : undefined,
									row.userAgent,
								]
									.filter(Boolean)
									.join(" · ") || undefined
							}
						/>
					</TableCell>
					<TableCell className="@max-md/table:hidden">
						<StatusDot tone={OUTCOME_TONES[row.outcome]}>
							{outcomeLabel(row.outcome)}
						</StatusDot>
					</TableCell>
				</TableRow>
			))}
		</ResourceTable>
	);
}

/** Organization settings → Audit log: who did what, for owners and admins.
    Kept for 90 days. */
export function AuditLogPage() {
	const { active } = useOrganization();
	const convex = useConvex();
	const { isAuthenticated } = useConvexAuth();
	const members = useQuery(
		api.account.members,
		isAuthenticated ? { organizationId: active.id } : "skip",
	);
	const [person, setPerson] = useState("all");
	const [action, setAction] = useState("all");
	const [from, setFrom] = useState("");
	const [to, setTo] = useState("");
	const [exporting, setExporting] = useState(false);
	const fromId = useId();
	const toId = useId();
	const filters = {
		organizationId: active.id,
		...(person !== "all" ? { actorUserId: person } : {}),
		...(action !== "all" ? { action } : {}),
		...(from ? { from: dayStart(from) } : {}),
		...(to ? { to: dayEnd(to) } : {}),
	};
	const { results, status, loadMore } = usePaginatedQuery(
		api.audit.list,
		isAuthenticated ? filters : "skip",
		{ initialNumItems: PAGE },
	);
	const filtered = person !== "all" || action !== "all" || from || to;

	const exportCsv = async () => {
		setExporting(true);
		try {
			const rows: AuditRow[] = [];
			let cursor: string | null = null;
			for (;;) {
				const page: FunctionReturnType<typeof api.audit.list> =
					await convex.query(api.audit.list, {
						...filters,
						paginationOpts: { numItems: EXPORT_PAGE, cursor },
					});
				rows.push(...page.page);
				if (page.isDone || rows.length >= EXPORT_LIMIT) break;
				cursor = page.continueCursor;
			}
			const blob = new Blob([auditCsv(rows.slice(0, EXPORT_LIMIT))], {
				type: "text/csv;charset=utf-8",
			});
			const link = document.createElement("a");
			link.href = URL.createObjectURL(blob);
			link.download = `audit-log-${active.slug}-${new Date().toISOString().slice(0, 10)}.csv`;
			link.click();
			URL.revokeObjectURL(link.href);
			if (rows.length > EXPORT_LIMIT) {
				toast.info(
					`Exported the newest ${EXPORT_LIMIT.toLocaleString()} events; narrow the filter for older ones.`,
				);
			}
		} catch (error) {
			toast.error(errorMessage(error));
		} finally {
			setExporting(false);
		}
	};

	return (
		<div className="flex w-full min-w-0 flex-col gap-6 pb-10">
			<PageHeader
				title="Audit log"
				description="Who did what in this organization: sign-ins, people and access, and changes to projects, services, servers and connections. Kept for 90 days."
			>
				<Button
					variant="outline"
					disabled={exporting || results.length === 0}
					onClick={() => void exportCsv()}
				>
					<DownloadIcon data-icon="inline-start" />
					{exporting ? "Exporting…" : "Export CSV"}
				</Button>
			</PageHeader>
			<Toolbar>
				<FilterSelect
					label="Person"
					value={person}
					onValueChange={setPerson}
					allLabel="Everyone"
					options={(members ?? []).map((member) => ({
						value: member.userId,
						label: member.name || member.email,
					}))}
				/>
				<FilterSelect
					label="Action"
					value={action}
					onValueChange={setAction}
					options={ACTION_OPTIONS}
				/>
				<div className="flex flex-wrap items-center gap-2">
					<span className="flex items-center gap-2">
						<Label
							htmlFor={fromId}
							className="w-9 text-muted-foreground text-sm"
						>
							From
						</Label>
						<Input
							id={fromId}
							type="date"
							className="h-8 w-40"
							value={from}
							max={to || undefined}
							onChange={(event) => setFrom(event.target.value)}
						/>
					</span>
					<span className="flex items-center gap-2">
						<Label htmlFor={toId} className="w-9 text-muted-foreground text-sm">
							To
						</Label>
						<Input
							id={toId}
							type="date"
							className="h-8 w-40"
							value={to}
							min={from || undefined}
							onChange={(event) => setTo(event.target.value)}
						/>
					</span>
				</div>
				{filtered ? (
					<Button
						variant="ghost"
						size="sm"
						onClick={() => {
							setPerson("all");
							setAction("all");
							setFrom("");
							setTo("");
						}}
					>
						<CloseIcon data-icon="inline-start" />
						Clear filters
					</Button>
				) : null}
			</Toolbar>
			{status === "LoadingFirstPage" ? (
				<ListLoading />
			) : results.length === 0 ? (
				<EmptyState
					icon={LogsIcon}
					title={filtered ? "No matching events" : "No events yet"}
					description={
						filtered
							? "Nothing in the log matches these filters."
							: "Sign-ins and changes in this organization show up here, newest first."
					}
				/>
			) : (
				<div className="flex flex-col gap-3">
					<AuditRows rows={results} />
					{status === "CanLoadMore" || status === "LoadingMore" ? (
						<Button
							variant="outline"
							className="self-center"
							isLoading={status === "LoadingMore"}
							onClick={() => loadMore(PAGE)}
						>
							<HistoryIcon data-icon="inline-start" />
							Load older events
						</Button>
					) : null}
				</div>
			)}
		</div>
	);
}
