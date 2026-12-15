"use client";

import { api } from "@panara-cloud/backend/api";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ProtectedIcon } from "@/components/glyphs";
import { LogoTile } from "@/components/icons/settings-icons";
import { ListLoading } from "@/components/settings/form-kit";
import { TableCell, TableRow } from "@/components/ui/table";
import { ResourceTable, Th } from "@/components/ui-kit/primitives";
import {
	RowMenu,
	SettingsEmpty,
	SettingsListHeader,
} from "@/components/ui-kit/settings-list";
import { errorMessage } from "@/lib/auth/errors";
import { useOrganization } from "@/lib/organization";
import { usePermissions } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import {
	extractLeafCommonName,
	getCertificateChainInfo,
	getExpirationStatus,
} from "./utils";

const DOT = {
	valid: "bg-success",
	warning: "bg-warning",
	expired: "bg-destructive",
	unknown: "bg-muted-foreground/50",
} as const;

export const ShowCertificates = () => {
	const { active } = useOrganization();
	const remove = useMutation(api.infra.certificates.remove);
	const certificates = useQuery(api.infra.certificates.listDetailed, {
		organizationId: active.id,
	});
	const permissions = usePermissions();

	return (
		<div className="flex w-full min-w-0 flex-col gap-6 max-sm:[&>div:first-child_a]:min-h-9">
			<SettingsListHeader
				title="Certificates"
				description="Your own TLS certificates, for domains Let's Encrypt can't issue. Most domains don't need one."
				addHref={
					permissions?.certificate.create
						? "/settings/certificates/new"
						: undefined
				}
				addLabel="Add certificate"
			/>
			{certificates === undefined ? (
				<ListLoading />
			) : certificates.length === 0 ? (
				<SettingsEmpty
					icon={ProtectedIcon}
					title="No certificates"
					description="Domains get Let's Encrypt certificates automatically. Upload one here only for wildcard or internal CA certificates."
				/>
			) : (
				<ResourceTable
					headers={
						<>
							<Th>Name</Th>
							<Th className="@max-lg/table:hidden">Common name</Th>
							<Th className="@max-2xl/table:hidden">Server</Th>
							<Th>Expires</Th>
							<Th className="w-12" />
						</>
					}
				>
					{certificates.map((certificate) => {
						const expiration = getExpirationStatus(certificate.certificateData);
						const chain = getCertificateChainInfo(certificate.certificateData);
						const commonName = extractLeafCommonName(
							certificate.certificateData,
						);
						return (
							<TableRow key={certificate._id}>
								<TableCell className="@max-2xl/table:w-full @max-2xl/table:max-w-0">
									<span
										className={cn(
											"flex items-center gap-3 font-medium",
											expiration.status === "expired" &&
												"text-muted-foreground",
										)}
									>
										<LogoTile glyph>
											<ProtectedIcon />
										</LogoTile>
										<span className="min-w-0 @max-2xl/table:whitespace-normal @max-2xl/table:wrap-anywhere">
											{certificate.name}
										</span>
									</span>
								</TableCell>
								<TableCell className="font-mono text-[13px] @max-lg/table:hidden @max-2xl/table:max-w-40 @max-2xl/table:whitespace-normal @max-2xl/table:wrap-anywhere">
									{commonName ?? "—"}
									{chain.isChain ? (
										<span className="text-muted-foreground">
											{" "}
											· chain of {chain.count}
										</span>
									) : null}
								</TableCell>
								<TableCell className="@max-2xl/table:hidden">
									{certificate.server
										? certificate.server.name
										: "Panara Cloud host"}
								</TableCell>
								<TableCell>
									<span
										className={cn(
											"flex items-center gap-2 @max-2xl/table:whitespace-normal @lg/table:@max-2xl/table:min-w-36",
											expiration.status === "expired" && "text-destructive",
										)}
									>
										<span
											className={cn(
												"size-1.5 shrink-0 rounded-full",
												DOT[expiration.status],
											)}
										/>
										{expiration.message}
									</span>
								</TableCell>
								<TableCell className="text-right max-sm:[&>button]:size-9">
									<RowMenu
										label={certificate.name}
										editHref={
											permissions?.certificate.update
												? `/settings/certificates/${certificate._id}`
												: undefined
										}
										deleteTitle="Delete certificate?"
										deleteDescription="Traefik stops serving it; affected domains fall back to Let's Encrypt."
										onDelete={
											permissions?.certificate.delete
												? async () => {
														try {
															await remove({ certificateId: certificate._id });
															toast.success("Certificate deleted");
														} catch (error) {
															toast.error(errorMessage(error));
														}
													}
												: undefined
										}
									/>
								</TableCell>
							</TableRow>
						);
					})}
				</ResourceTable>
			)}
		</div>
	);
};
