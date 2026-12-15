"use client";

import { useState } from "react";
import { ImportProject } from "@/components/dashboard/project/export-import/import-project";
import { ImportIcon } from "@/components/glyphs";
import { Segmented } from "@/components/shared/segmented";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui-kit/primitives";
import { useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import Link from "@/lib/router/link";
import { FlowHeader, useFlowContext } from "./shared";

/** `/new/import` (P-15). */
export function ImportPage() {
	const { chooser, projectName } = useFlowContext();
	const permissions = usePermissions();
	const { active } = useOrganization();
	const [kind, setKind] = useState<"json" | "base64">("base64");
	const canTransfer =
		permissions.project.create &&
		(active.role === "owner" || active.role === "admin");
	return (
		<div className="flex w-full flex-col gap-6 pb-16">
			<FlowHeader
				backHref={chooser}
				backLabel="New service"
				title="Import"
				description="Bring services in from another Panara Cloud instance."
			/>
			<Segmented
				aria-label="Import kind"
				value={kind}
				onValueChange={setKind}
				items={[
					{ value: "base64", label: "Compose bundle (base64)" },
					...(canTransfer
						? [{ value: "json" as const, label: "Project export (.json)" }]
						: []),
				]}
			/>
			{kind === "base64" ? (
				<EmptyState
					icon={ImportIcon}
					title="Paste a compose bundle"
					description={`A base64 export of a compose file with its config files. You preview the services and mounts before it's added to ${projectName ?? "this project"}.`}
				>
					<Button render={<Link href={`${chooser}/import/bundle`} />}>
						Paste bundle…
					</Button>
				</EmptyState>
			) : (
				<EmptyState
					icon={ImportIcon}
					title="Import a Panara Cloud export"
					description="A project .json exported from Project settings, with secrets encrypted by a passphrase. It's created as a new project with its environments; its services start stopped."
				>
					<ImportProject label="Choose .json…" icon={false} />
				</EmptyState>
			)}
		</div>
	);
}
