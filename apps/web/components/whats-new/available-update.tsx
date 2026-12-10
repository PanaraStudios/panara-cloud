import { releaseUrl } from "@panara-cloud/backend/changelog";
import { UpdateWebServer } from "@/components/dashboard/settings/web-server/update-webserver";
import { availableReleases } from "@/lib/releases";
import { ReleaseEntry } from "./release-entry";

type Update = {
	updateAvailable: boolean;
	latestVersion: string | null;
	releaseNotes: string | null;
};

// The release an update would install, with the releases between it and
// the running one, and the button that installs it. With `retry` the
// button shows after a failed update even when no release is offered.
export function AvailableUpdate({
	update,
	version,
	running,
	retry = false,
}: {
	update: Update;
	version: string | null;
	running: boolean;
	retry?: boolean;
}) {
	const latest = update.updateAvailable ? update.latestVersion : null;
	if (!latest && !retry) return null;
	const { releases, hasLatest } = latest
		? availableReleases(update.releaseNotes, version, latest)
		: { releases: [], hasLatest: false };
	return (
		<section className="flex flex-col gap-6 pb-4">
			<div className="flex flex-wrap items-center gap-3">
				<UpdateWebServer
					buttonClassName="w-auto"
					label={retry ? "Retry update" : `Update to ${latest}`}
					version={latest}
					disabledReason={running ? "An update is running" : null}
				/>
			</div>
			{latest && !hasLatest ? (
				<p className="text-muted-foreground text-sm">
					The changelog has no notes for {latest} yet. They are on{" "}
					<a
						href={releaseUrl(latest)}
						className="underline underline-offset-2"
						target="_blank"
						rel="noreferrer"
					>
						its GitHub release page
					</a>
					.
				</p>
			) : null}
			{releases.map((release) => (
				<ReleaseEntry
					key={release.version}
					release={release}
					badge={release.version === latest ? "Available" : "Included"}
					badgeVariant="info"
				/>
			))}
		</section>
	);
}
