import { WhatsNew } from "@/components/whats-new/whats-new";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "What's new" };

export default function Page() {
	return <WhatsNew />;
}
