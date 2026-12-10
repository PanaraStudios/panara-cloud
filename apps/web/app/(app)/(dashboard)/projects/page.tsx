import { ProjectsList } from "@/components/project-pages/projects-list";
import type { Metadata } from "@/lib/router";

export const metadata: Metadata = { title: "Projects" };

export default function Page() {
	return <ProjectsList />;
}
