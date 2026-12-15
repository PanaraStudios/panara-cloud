import { NewHostSchedulePage } from "@/components/activity/schedule-form-pages";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "New host schedule" };

export default function Page() {
	return <NewHostSchedulePage />;
}
