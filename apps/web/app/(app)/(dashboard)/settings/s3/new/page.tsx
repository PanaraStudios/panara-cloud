import { DestinationPage } from "@/components/dashboard/settings/destination/handle-destinations";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New S3 destination" };

export default function Page() {
	return <DestinationPage />;
}
