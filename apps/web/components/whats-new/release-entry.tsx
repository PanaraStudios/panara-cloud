import type { Release } from "@panara-cloud/backend/changelog";
import { Badge } from "@/components/ui/badge";
import { ReleaseNotes } from "./release-notes";

// One release: the version, its date and an optional badge ("Available",
// "This version") over its notes. The available update and the history on
// the What's new page, and the Updates settings, all use it.
export function ReleaseEntry({
	release,
	badge,
	badgeVariant = "secondary",
}: {
	release: Release;
	badge?: string | null;
	badgeVariant?: "secondary" | "info";
}) {
	return (
		<section className="flex flex-col gap-3">
			<header className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<h2 className="font-medium font-mono text-base text-foreground">
					{release.version ?? "Unreleased"}
				</h2>
				{release.date ? (
					<p className="font-mono text-[13px] text-muted-foreground">
						{release.date}
					</p>
				) : null}
				{badge ? <Badge variant={badgeVariant}>{badge}</Badge> : null}
			</header>
			<ReleaseNotes markdown={release.body} version={release.version} />
		</section>
	);
}
