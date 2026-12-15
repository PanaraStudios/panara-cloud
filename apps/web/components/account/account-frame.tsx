"use client";

import { UserIcon } from "@/components/glyphs";
import { SectionMenu } from "@/components/shell/section-menu";
import { NestedPage, PageHeader } from "@/components/ui-kit/primitives";
import { authClient } from "@/lib/auth/client";
import { accountNav } from "@/lib/navigation";

/** `/account/*`: the signed-in person's own pages, as rows of the second
    sidebar, under one header. */
export function AccountFrame({ children }: { children: React.ReactNode }) {
	const session = authClient.useSession();
	return (
		<div className="flex w-full flex-col gap-6">
			<SectionMenu
				menu={{
					label: "Account",
					head: {
						mark: <UserIcon />,
						title: "Account",
						detail: session.data?.user.email,
					},
					groups: [
						{
							items: accountNav.map((item) => ({
								title: item.title,
								href: item.url,
								icon: item.icon,
							})),
						},
					],
				}}
			/>
			<PageHeader
				title="Account"
				description="Your profile and how you sign in, in every organization."
			/>
			<NestedPage>{children}</NestedPage>
		</div>
	);
}
