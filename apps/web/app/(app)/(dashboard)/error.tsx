"use client";

import {
	HomeIcon,
	LockIcon,
	OfflineIcon,
	RetryIcon,
} from "@/components/glyphs";
import { SectionMenu } from "@/components/shell/section-menu";
import { Button } from "@/components/ui/button";
import { AccessDeniedState, EmptyState } from "@/components/ui-kit/primitives";
import {
	type ErrorBoundaryProps,
	useServerError,
} from "@/hooks/use-server-error";
import { deniedResource } from "@/lib/access-denied";
import Link from "@/lib/router/link";

export default function DashboardError(props: ErrorBoundaryProps) {
	const retry = useServerError(props);
	const denied = deniedResource(props.error);

	// The area's own menu never loaded: the second sidebar still says what
	// happened and leads home, rather than waiting on a skeleton.
	const menu = (
		<SectionMenu
			menu={{
				label: "Page",
				back: { label: "Home", href: "/" },
				head: denied
					? { mark: <LockIcon />, title: "No access", detail: `This ${denied}` }
					: {
							mark: <OfflineIcon />,
							title: "Not available",
							detail: "This page didn't load",
						},
				groups: [],
			}}
		/>
	);

	if (denied) {
		return (
			<>
				{menu}
				<AccessDeniedState what={`this ${denied}`} />
			</>
		);
	}

	return (
		<>
			{menu}
			<EmptyState
				icon={OfflineIcon}
				title="Something went wrong"
				description="We hit an error loading this page. Try again, or go back home."
			>
				<div className="flex flex-wrap items-center justify-center gap-2">
					<Button onClick={retry}>
						<RetryIcon />
						Try again
					</Button>
					<Button
						variant="secondary"
						nativeButton={false}
						render={<Link href="/" />}
					>
						<HomeIcon />
						Back home
					</Button>
				</div>
			</EmptyState>
		</>
	);
}
