"use client";

import { useState } from "react";
import { CodeEditor } from "@/components/shared/code-editor";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import type { ReviewedTemplate } from "@/lib/template-import";

type Mount = ReviewedTemplate["template"]["mounts"][number];

/** What a loaded bundle will set up, read before it is imported: the
    compose file, its domains, environment variables and mounts (a mount
    opens to show its file). */
export function ImportReviewDialog({
	open,
	onOpenChange,
	template,
	description,
	importing,
	onImport,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	template: ReviewedTemplate | null;
	description: React.ReactNode;
	importing: boolean;
	onImport: () => void;
}) {
	const [mount, setMount] = useState<Mount | null>(null);
	const domains = template?.template.domains ?? [];
	const envs = template?.template.envs ?? [];
	const mounts = template?.template.mounts ?? [];
	return (
		<>
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
					<DialogHeader>
						<DialogTitle>Review import</DialogTitle>
						<DialogDescription>{description}</DialogDescription>
					</DialogHeader>
					<div className="-mr-1 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain pr-1">
						<ReviewPart title="Compose file">
							<div className="max-h-[45vh] overflow-auto rounded-md border">
								<CodeEditor
									language="yaml"
									value={template?.compose ?? ""}
									className="font-mono"
									readOnly
								/>
							</div>
						</ReviewPart>
						{domains.length > 0 ? (
							<ReviewPart title="Domains">
								<ul className="divide-y divide-border border-y text-sm">
									{domains.map((domain, index) => (
										<li
											key={index}
											className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"
										>
											<span className="font-medium">{domain.serviceName}</span>
											<span className="font-mono text-[13px] text-muted-foreground">
												{domain.host ?? ""}
												{domain.path ?? ""} → :{domain.port}
											</span>
										</li>
									))}
								</ul>
							</ReviewPart>
						) : null}
						{envs.length > 0 ? (
							<ReviewPart title="Environment variables">
								<ul className="divide-y divide-border border-y">
									{envs.map((env, index) => (
										<li
											key={index}
											className="truncate py-2 font-mono text-[13px]"
										>
											{env}
										</li>
									))}
								</ul>
							</ReviewPart>
						) : null}
						{mounts.length > 0 ? (
							<ReviewPart title="Mounts">
								<ul className="divide-y divide-border border-y">
									{mounts.map((item, index) => (
										<li key={index}>
											<button
												type="button"
												className="w-full truncate rounded-sm py-2 text-left font-mono text-[13px] outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
												onClick={() => setMount(item)}
											>
												{item.filePath}
											</button>
										</li>
									))}
								</ul>
							</ReviewPart>
						) : null}
					</div>
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => onOpenChange(false)}
						>
							Cancel
						</Button>
						<Button type="button" isLoading={importing} onClick={onImport}>
							Import
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog
				open={mount !== null}
				onOpenChange={(next) => {
					if (!next) setMount(null);
				}}
			>
				<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle className="break-all font-mono text-sm">
							{mount?.filePath}
						</DialogTitle>
						<DialogDescription>The file this mount writes.</DialogDescription>
					</DialogHeader>
					<div className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-md border">
						<CodeEditor
							language="yaml"
							value={mount?.content ?? ""}
							className="font-mono"
							readOnly
						/>
					</div>
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setMount(null)}
						>
							Close
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

function ReviewPart({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section className="flex min-w-0 flex-col gap-2">
			<h3 className="font-medium text-sm">{title}</h3>
			{children}
		</section>
	);
}
