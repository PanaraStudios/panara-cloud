import { RandomQuote } from "@/components/auth/random-quote";
import { QuoteIcon } from "@/components/glyphs";
import { Logo } from "@/components/logo";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";

// The form on the left under the logo, and from lg up a quote panel on the
// right in the Panara Studio look, in both themes.
export function AuthPageFrame({
	children,
	wide = false,
}: Readonly<{
	children: React.ReactNode;
	wide?: boolean;
}>) {
	return (
		<div className="grid min-h-svh lg:grid-cols-2">
			<div className="flex flex-col gap-4 p-6 md:p-10">
				<div className="flex justify-center gap-2 md:justify-start">
					<Link href="/" className="inline-flex">
						<Logo className="text-lg" />
					</Link>
				</div>
				<main className="flex flex-1 items-center justify-center">
					<div className={cn("w-full", wide ? "max-w-md" : "max-w-xs")}>
						{children}
					</div>
				</main>
			</div>
			<div className="relative hidden overflow-hidden bg-(--auth-panel) text-(--auth-panel-foreground) lg:block">
				{/* the studio's field: black, with violet light rising from below */}
				<div className="absolute inset-0 bg-(image:--gradient-auth-panel)" />
				<QuoteIcon
					className="absolute top-10 left-10 size-16 text-white/15"
					fill="currentColor"
					strokeWidth={0}
				/>

				<div className="relative flex h-full flex-col justify-end p-10">
					<RandomQuote />
				</div>
			</div>
		</div>
	);
}
