"use client";

import {
	CircleCheckIcon,
	InfoIcon,
	Loader2Icon,
	OctagonXIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";

const Toaster = ({ ...props }: ToasterProps) => {
	const { theme = "dark" } = useTheme();

	return (
		<Sonner
			theme={theme as ToasterProps["theme"]}
			className="toaster group"
			icons={{
				success: <CircleCheckIcon className="size-4 text-success" />,
				info: <InfoIcon className="size-4 text-info" />,
				warning: <TriangleAlertIcon className="size-4 text-warning" />,
				error: <OctagonXIcon className="size-4 text-destructive" />,
				loading: <Loader2Icon className="size-4 animate-spin" />,
			}}
			/* Bottom-right stack on the popover surface behind one hairline, 16px
			   radius, lifted shadow; the body stays ink and only the icon carries
			   the state's colour. */
			position="bottom-right"
			style={
				{
					"--normal-bg": "var(--popover)",
					"--normal-text": "var(--popover-foreground)",
					"--normal-border": "var(--popover-border)",
					"--border-radius": "1rem",
				} as React.CSSProperties
			}
			toastOptions={{
				classNames: {
					toast: "cn-toast font-sans shadow-lifted!",
					description: "text-muted-foreground!",
				},
			}}
			{...props}
		/>
	);
};

export { Toaster };
