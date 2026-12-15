"use client";

import { api } from "@panara-cloud/backend/api";
import { useQuery } from "convex/react";
import { PageHeader } from "@/components/ui-kit/primitives";
import { currentRelease } from "@/lib/releases";
import { AvailableUpdate } from "./available-update";
import { bundledReleases } from "./bundled";
import { ReleaseEntry } from "./release-entry";
import { BUNDLED_VERSION } from "./version";

export function WhatsNew() {
	const view = useQuery(api.updates.view, {});
	const lastUpdate = useQuery(api.infra.panel.lastUpdate, {});
	const releases = bundledReleases();
	const version = view?.version ?? null;
	const current = currentRelease(releases, version, BUNDLED_VERSION);
	return (
		<div className="flex flex-col gap-8">
			<PageHeader
				title="What's new"
				description="Changes in each release of Panara Cloud, newest first."
			/>
			{view?.update ? (
				<AvailableUpdate
					update={view.update}
					version={version ?? BUNDLED_VERSION}
					running={
						lastUpdate?.status === "queued" || lastUpdate?.status === "running"
					}
				/>
			) : null}
			<div className="flex flex-col gap-10">
				{releases.map((release) => (
					<ReleaseEntry
						key={release.version ?? "unreleased"}
						release={release}
						badge={current === release ? "This version" : null}
					/>
				))}
			</div>
		</div>
	);
}
