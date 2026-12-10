import { ServiceOverview } from "@/components/service/overview";
import { isDatabaseKind, isServiceKind, serviceUrl } from "@/lib/navigation";
import {
	type Metadata,
	redirect,
	useParams,
	useSearchParams,
} from "@/lib/router";

export const metadata: Metadata = { title: "Service" };

export default function Page() {
	const { projectId, environmentId, kind, id } = useParams<{
		projectId: string;
		environmentId: string;
		kind: string;
		id: string;
	}>();
	// Deploy notifications sent up to 0.2.1 link to `?tab=deployments`.
	const tab = useSearchParams().get("tab");
	if (tab === "deployments" && isServiceKind(kind) && !isDatabaseKind(kind)) {
		redirect(serviceUrl({ projectId, environmentId, kind, id }, "deployments"));
	}
	return <ServiceOverview />;
}
