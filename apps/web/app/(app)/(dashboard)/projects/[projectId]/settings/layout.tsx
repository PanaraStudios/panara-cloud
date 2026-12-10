import { ProjectSettings } from "@/components/project-pages/project-settings";

// Project settings are one page; the pages under this layout only name the
// section it shows, so moving between sections never remounts the form.
export default function ProjectSettingsLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<>
			<ProjectSettings />
			{children}
		</>
	);
}
