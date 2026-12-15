"use client";

import { api } from "@panara-cloud/backend/api";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	AddIcon,
	FavouriteIcon,
	SelectorIcon,
	SettingsIcon,
} from "@/components/glyphs";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { errorMessage } from "@/lib/auth/errors";
import {
	type Organization,
	useIsInstanceAdmin,
	useOrganization,
} from "@/lib/organization";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";
import { AddOrganization } from "./add-organization";
import { headerControl } from "./header-controls";

// opensend's TeamGlyph: the logo, else the initial on an icon tile.
export function OrganizationMark({
	organization,
	className,
}: {
	organization: Pick<Organization, "name" | "logo">;
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"icon-tile size-7 overflow-hidden rounded-lg text-xs font-semibold",
				className,
			)}
		>
			{organization.logo ? (
				<img
					src={organization.logo}
					alt=""
					className="size-full object-cover"
				/>
			) : (
				(organization.name.trim()[0]?.toUpperCase() ?? "?")
			)}
		</span>
	);
}

/** The organization menu at the top of the sidebar: the organizations this
    person belongs to, the open one ticked, and under them what can be done
    with the open one (make it the one that opens at sign-in, its settings)
    and "Add organization" for the instance admin. Renaming, the logo and
    deleting are in Settings → General. The shell hides the menu while there
    is only one organization. It sits on the header band beside the brand,
    and at the head of a phone's sheet. */
export function OrganizationSwitcher({
	placement = "sidebar",
}: {
	placement?: "header" | "sidebar";
}) {
	const { organizations, active, canManage, switchTo } = useOrganization();
	const instanceAdmin = useIsInstanceAdmin();
	const [adding, setAdding] = useState(false);
	const setDefaultOrganization = useMutation(
		api.account.setDefaultOrganization,
	);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						placement === "header" ? (
							<button
								type="button"
								className={cn(
									headerControl,
									"h-9 min-w-0 gap-2 px-2 text-header-foreground [&_svg]:size-4",
								)}
								aria-label={`Organization: ${active.name}. Switch organization`}
							/>
						) : (
							<SidebarMenuButton
								size="lg"
								className="h-10 text-foreground"
								aria-label={`Organization: ${active.name}. Switch organization`}
							/>
						)
					}
				>
					<OrganizationMark
						organization={active}
						className={
							placement === "header"
								? "size-6 rounded-md border-header-border bg-header-field text-[11px] text-header-foreground shadow-none"
								: undefined
						}
					/>
					<span
						className={cn(
							"min-w-0 truncate text-left font-semibold text-sm tracking-tight",
							placement === "sidebar" && "flex-1",
						)}
					>
						{active.name}
					</span>
					<SelectorIcon className="ml-auto size-4 text-muted-foreground" />
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align="start"
					className="w-64 max-w-[calc(100vw-1rem)]"
				>
					<DropdownMenuGroup>
						<DropdownMenuLabel>Organizations</DropdownMenuLabel>
						<DropdownMenuRadioGroup
							value={active.id}
							onValueChange={(next) => {
								switchTo(String(next)).catch(() =>
									toast.error("Couldn't switch organization"),
								);
							}}
						>
							{organizations.map((organization) => (
								<DropdownMenuRadioItem
									key={organization.id}
									value={organization.id}
									autoIcon={false}
									closeOnClick
								>
									<OrganizationMark
										organization={organization}
										className="size-6 rounded-md text-[11px]"
									/>
									<span className="min-w-0 flex-1 truncate">
										{organization.name}
									</span>
									{organization.isDefault ? (
										<span className="shrink-0 text-muted-foreground text-xs">
											Default
										</span>
									) : null}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						{active.isDefault ? null : (
							<DropdownMenuItem
								onClick={() => {
									setDefaultOrganization({ organizationId: active.id })
										.then(() =>
											toast.success(`${active.name} opens when you sign in`),
										)
										.catch((error) =>
											toast.error(
												errorMessage(error) ||
													"Couldn't change the default organization",
											),
										);
								}}
							>
								<FavouriteIcon />
								Make this my default
							</DropdownMenuItem>
						)}
						{canManage ? (
							<DropdownMenuItem render={<Link href="/settings/general" />}>
								<SettingsIcon />
								Organization settings
							</DropdownMenuItem>
						) : null}
						{instanceAdmin ? (
							<DropdownMenuItem onClick={() => setAdding(true)}>
								<AddIcon />
								Add organization
							</DropdownMenuItem>
						) : null}
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			{adding ? <AddOrganization open onOpenChange={setAdding} /> : null}
		</>
	);
}
