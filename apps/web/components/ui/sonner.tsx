"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
	CloseIcon,
	InfoIcon,
	KillIcon,
	SuccessIcon,
	WarningIcon,
} from "@/components/glyphs";
import { Loader } from "@/components/ui/loader";

const Toaster = ({ ...props }: ToasterProps) => {
	const { theme = "dark" } = useTheme();

	return (
		<Sonner
			theme={theme as ToasterProps["theme"]}
			/* At phone widths the library stretches the list past the right edge
			   and corrects for it on each toast; an auto width lets the toast's
			   own max-width do that job instead. */
			className="toaster group max-[600px]:w-auto!"
			icons={{
				success: <SuccessIcon className="size-[18px] text-success" />,
				info: <InfoIcon className="size-[18px] text-info" />,
				warning: <WarningIcon className="size-[18px] text-warning" />,
				error: <KillIcon className="size-[18px] text-destructive" />,
				loading: <Loader />,
				close: <CloseIcon className="size-3.5" />,
			}}
			/* Top-centre stack, pure white in light and pure black in dark, behind
			   one hairline, 14px
			   radius, lifted shadow; 12px of padding around an 18px icon and
			   14px text, so the message fills its toast instead of floating in
			   it; the body stays ink and only the icon carries
			   the state's colour. A toast is as wide as its message, up to
			   --width (30rem, or the window less a 16px gutter each side); a
			   longer message wraps. The list is always expanded: collapsed, a
			   wide toast would show as an empty bar behind a narrow one. The
			   state icon sits on the first line of the message; the close
			   button is the row's last cell, full height behind a hairline. */
			position="top-center"
			/* Under the header band, never over its search. */
			offset={{ top: "calc(var(--header-height) + 0.75rem)" }}
			mobileOffset={{ top: "calc(var(--header-height) + 0.5rem)" }}
			expand
			closeButton
			style={
				{
					"--width": "min(30rem, calc(100vw - 2rem))",
					"--normal-bg": "var(--toast)",
					"--normal-text": "var(--popover-foreground)",
					"--normal-border": "var(--toast-border)",
					"--border-radius": "0.875rem",
				} as React.CSSProperties
			}
			toastOptions={{
				classNames: {
					toast:
						"cn-toast inset-x-0! mx-auto! w-fit! max-w-full! gap-2.5! py-3! pr-3! pl-3.5! font-sans text-sm! shadow-lifted!",
					title: "leading-5!",
					description: "text-[13px]! text-muted-foreground!",
					icon: "mx-0! mt-px size-[18px]! self-start",
					closeButton:
						"static! order-last -my-3 -mr-3 ml-1 h-auto! w-10! shrink-0 self-stretch transform-none! rounded-l-none! rounded-r-[calc(0.875rem-1px)]! border-0! border-l! border-l-(--toast-border)! bg-transparent! text-muted-foreground! transition-colors hover:bg-accent! hover:text-foreground! focus-visible:shadow-none! focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
				},
			}}
			{...props}
		/>
	);
};

export { Toaster };
