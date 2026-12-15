"use client";

import { FirewallIcon } from "@/components/glyphs";
import { AlertBlock } from "@/components/shared/alert-block";
import { Badge } from "@/components/ui/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { ErrorState, LoadingState, SectionHeader } from "./section-header";
import { useSecurityQuery } from "./use-security";

type ExposedPorts = {
	ports: {
		protocol: string;
		port: number;
		addresses: string[];
		process: string | null;
		dockerName: string | null;
		label: string | null;
		risk: "critical" | "high" | "medium" | "info";
	}[];
	ufw: {
		installed: boolean;
		active: boolean;
		defaultIncoming: string | null;
	};
};

const RISK_BADGES = {
	critical: { variant: "destructive", label: "Critical" },
	high: { variant: "warning", label: "High" },
	medium: { variant: "warning", label: "Review" },
	info: { variant: "secondary", label: "Expected" },
} as const;

interface Props {
	serverId: string;
}

export const ExposedPortsTab = ({ serverId }: Props) => {
	const { data, isPending, isError, error, refetch, isRefetching } =
		useSecurityQuery<ExposedPorts>(serverId, "exposedPorts");

	if (isPending) return <LoadingState label="Scanning listening ports..." />;
	if (isError)
		return (
			<ErrorState
				message={error.message}
				onRetry={() => refetch()}
				isRetrying={isRefetching}
			/>
		);

	const ports = data?.ports ?? [];
	const ufw = data?.ufw;
	const risky = ports.filter(
		(port) => port.risk === "critical" || port.risk === "high",
	);
	const hasDockerPorts = ports.some((port) => port.dockerName);

	return (
		<div className="flex flex-col gap-4">
			<SectionHeader
				icon={FirewallIcon}
				title="Firewall"
				description="Ports listening on a public interface of this server."
				onRefresh={() => refetch()}
				isRefreshing={isRefetching}
			/>

			<div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4 text-sm">
				<span className="font-medium">Firewall (UFW)</span>
				{!ufw?.installed ? (
					<Badge variant="secondary">Not installed</Badge>
				) : (
					<>
						<Badge variant={ufw.active ? "success" : "destructive"}>
							{ufw.active ? "Active" : "Inactive"}
						</Badge>
						{ufw.active && ufw.defaultIncoming && (
							<span className="text-muted-foreground">
								Default incoming:{" "}
								<span className="font-medium text-foreground">
									{ufw.defaultIncoming}
								</span>
							</span>
						)}
					</>
				)}
			</div>

			{risky.length > 0 && (
				<AlertBlock type="error">
					{risky.length} sensitive{" "}
					{risky.length === 1 ? "port is" : "ports are"} reachable from outside.
					Unless they are meant to be public, stop publishing them or restrict
					access with a firewall at your cloud provider.
				</AlertBlock>
			)}
			{hasDockerPorts && (
				<AlertBlock type="warning">
					Ports published by Docker bypass UFW rules: blocking them in UFW does
					not make them private.
				</AlertBlock>
			)}

			<div className="overflow-hidden rounded-xl border border-border bg-card">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Port</TableHead>
							<TableHead className="@max-md/table:hidden">Service</TableHead>
							<TableHead>Process</TableHead>
							<TableHead className="@max-xl/table:hidden">
								Listening on
							</TableHead>
							<TableHead>Risk</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{ports.length === 0 ? (
							<TableRow>
								<TableCell
									colSpan={5}
									className="text-center text-muted-foreground"
								>
									No public ports found
								</TableCell>
							</TableRow>
						) : (
							ports.map((port) => {
								const badge = RISK_BADGES[port.risk];
								return (
									<TableRow key={`${port.protocol}/${port.port}`}>
										<TableCell className="whitespace-nowrap font-mono text-[13px]">
											{port.port}/{port.protocol}
										</TableCell>
										<TableCell className="whitespace-nowrap @max-md/table:hidden">
											{port.label ?? "Unknown"}
										</TableCell>
										<TableCell className="w-full max-w-0">
											<div className="flex min-w-0 flex-col">
												<span
													className="truncate font-mono text-[13px]"
													title={port.dockerName ?? port.process ?? undefined}
												>
													{port.dockerName ?? port.process ?? "-"}
												</span>
												{port.dockerName && (
													<span className="text-xs text-muted-foreground">
														Docker
													</span>
												)}
											</div>
										</TableCell>
										<TableCell className="whitespace-nowrap font-mono text-xs @max-xl/table:hidden">
											{port.addresses.join(", ")}
										</TableCell>
										<TableCell>
											<Badge variant={badge.variant}>{badge.label}</Badge>
										</TableCell>
									</TableRow>
								);
							})
						)}
					</TableBody>
				</Table>
			</div>
		</div>
	);
};
