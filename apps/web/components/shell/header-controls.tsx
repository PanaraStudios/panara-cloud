"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useQuery } from "convex/react";
import type * as React from "react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The newer release to install, while there is one (instance admins only). */
export function useAvailableUpdate() {
	// The login drops for a moment while a password or 2FA change renews it.
	const { isAuthenticated } = useConvexAuth();
	const view = useQuery(api.updates.view, isAuthenticated ? {} : "skip");
	return view?.update?.updateAvailable ? view.update.latestVersion : null;
}

export const headerControl =
	"inline-flex shrink-0 items-center justify-center rounded-lg text-header-muted outline-hidden transition-colors hover:bg-header-hover hover:text-header-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring aria-[current=page]:bg-header-hover aria-[current=page]:text-header-foreground data-popup-open:bg-header-hover data-popup-open:text-header-foreground [&_svg]:size-[18px] [&_svg]:shrink-0";

/** An icon button on the band, with its name in a tooltip below it. Menus
    pass it as their trigger's `render`. */
export function HeaderButton({
	render,
	tooltip,
	className,
	...props
}: useRender.ComponentProps<"button"> &
	React.ComponentProps<"button"> & { tooltip: React.ReactNode }) {
	const trigger = useRender({
		defaultTagName: "button",
		props: mergeProps<"button">(
			{ className: cn(headerControl, "size-9", className) },
			props,
		),
		render: <TooltipTrigger render={render} />,
	});
	return (
		<Tooltip>
			{trigger}
			<TooltipContent side="bottom">{tooltip}</TooltipContent>
		</Tooltip>
	);
}
