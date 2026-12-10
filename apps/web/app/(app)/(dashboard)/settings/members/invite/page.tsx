import { InviteMemberPage } from "@/components/dashboard/settings/users/add-invitation";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Invite member" };

export default function Page() {
	return <InviteMemberPage />;
}
