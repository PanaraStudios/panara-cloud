import { NotificationChannelPage } from "@/components/dashboard/settings/notifications/handle-notifications";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New notification channel" };

export default function Page() {
	return <NotificationChannelPage />;
}
