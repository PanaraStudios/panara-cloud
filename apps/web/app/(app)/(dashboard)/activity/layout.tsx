import { ActivityFrame } from "@/components/activity/activity-ui";

export default function Layout({ children }: { children: React.ReactNode }) {
	return <ActivityFrame>{children}</ActivityFrame>;
}
