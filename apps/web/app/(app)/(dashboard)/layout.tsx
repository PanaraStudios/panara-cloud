import { AppShell, ShellSkeleton } from "@/components/app-shell";
import { useAccount } from "@/lib/auth/gate";

export default function DashboardLayout({
	children,
}: Readonly<{ children: React.ReactNode }>) {
	const account = useAccount();
	if (!account) return <ShellSkeleton />;
	return (
		<AppShell
			account={{
				name: account.name,
				email: account.email,
				image: account.image,
			}}
		>
			{children}
		</AppShell>
	);
}
