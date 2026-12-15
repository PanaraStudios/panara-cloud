"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { releaseLink } from "@/lib/releases";

const DISALLOWED = ["img", "script", "iframe", "object", "embed", "style"];

// Release notes are markdown from the repo or from a fetched changelog.
// skipHtml drops raw tags, so a note cannot inject markup. Headings inside
// a release ("### Fixed") stay smaller than the release's own title, and
// inline code shows without the backticks typography adds around it.
export function ReleaseNotes({
	markdown,
	version,
}: {
	markdown: string;
	version?: string | null;
}) {
	return (
		<div className="prose prose-sm dark:prose-invert max-w-none wrap-break-word text-sm prose-headings:mt-5 prose-headings:mb-2 prose-headings:font-medium prose-headings:text-foreground prose-headings:text-sm prose-code:font-normal prose-code:before:content-none prose-code:after:content-none [&>:first-child]:mt-0">
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				skipHtml
				disallowedElements={DISALLOWED}
				unwrapDisallowed
				components={{
					a: ({ href, children }) => (
						<a
							href={releaseLink(href, version)}
							target="_blank"
							rel="noreferrer"
						>
							{children}
						</a>
					),
				}}
			>
				{markdown}
			</ReactMarkdown>
		</div>
	);
}
