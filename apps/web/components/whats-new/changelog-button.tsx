import { LogsIcon } from "@/components/glyphs";
import { buttonVariants } from "@/components/ui/button";
import { publicChangelogLink } from "@/lib/public-changelog";
import { cn } from "@/lib/utils";

// Opens one release on the public changelog in a new tab: a link that looks
// like an outline button, so assistive tech announces it as a link.
export function ChangelogButton({
	version,
	className,
}: {
	version: string | null | undefined;
	className?: string;
}) {
	return (
		<a
			href={publicChangelogLink(version)}
			target="_blank"
			rel="noopener noreferrer"
			className={cn(
				buttonVariants({ variant: "outline", size: "sm" }),
				className,
			)}
		>
			<LogsIcon data-icon="inline-start" />
			View changelog
		</a>
	);
}
