import { EditSchedulePage } from "@/components/activity/schedule-form-pages";
import type { Metadata } from "@/lib/router";
import { useParams } from "@/lib/router";

export const metadata: Metadata = { title: "Edit schedule" };

export default function Page() {
	const { scheduleId } = useParams<{ scheduleId: string }>();
	return <EditSchedulePage scheduleId={scheduleId} />;
}
