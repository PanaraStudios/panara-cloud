"use client";

import { useDatabase } from "@/components/dashboard/database/use-database";
import { ToggleVisibilityInput } from "@/components/shared/toggle-visibility-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";

interface Props {
	libsqlId: string;
}
export const ShowInternalLibsqlCredentials = ({ libsqlId }: Props) => {
	const data = useDatabase(libsqlId);
	return (
		<>
			<div className="flex w-full flex-col gap-5 ">
				<section className="flex min-w-0 flex-col gap-4">
					<div className="space-y-1">
						<h2 className="font-semibold text-[15px] leading-snug">
							Internal credentials
						</h2>
					</div>
					<div className="flex w-full flex-row gap-4">
						<div className="grid w-full items-start gap-4 md:grid-cols-2">
							<div className="flex flex-col gap-2">
								<Label htmlFor="libsql-user">User</Label>
								<Input
									id="libsql-user"
									enableCopyButton
									disabled
									value={data?.databaseUser}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="libsql-sqld-node">sqld node</Label>
								<Select names="node" value={data?.sqldNode} disabled>
									<SelectTrigger id="libsql-sqld-node" className="w-full">
										<SelectValue placeholder="Select Node type" />
									</SelectTrigger>
									<SelectContent>
										{["primary", "replica"].map((node) => (
											<SelectItem key={node} value={node}>
												{node.charAt(0).toUpperCase() + node.slice(1)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="libsql-password">Password</Label>
								<div className="flex flex-row gap-4">
									<ToggleVisibilityInput
										id="libsql-password"
										disabled
										value={data?.databasePassword}
									/>
								</div>
							</div>

							<div className="grid items-start gap-4 sm:grid-cols-3 md:col-span-2">
								<div className="w-full flex flex-col gap-2">
									<Label htmlFor="libsql-internal-port-container">
										Internal port (container)
									</Label>
									<Input
										id="libsql-internal-port-container"
										enableCopyButton
										disabled
										value="8080"
									/>
								</div>
								<div className="w-full flex flex-col gap-2">
									<Label htmlFor="libsql-internal-grpc-port-container">
										Internal gRPC port (container)
									</Label>
									<Input
										id="libsql-internal-grpc-port-container"
										enableCopyButton
										disabled
										value="5001"
									/>
								</div>
								<div className="w-full flex flex-col gap-2">
									<Label htmlFor="libsql-internal-admin-port-container">
										Internal admin port (container)
									</Label>
									<Input
										id="libsql-internal-admin-port-container"
										enableCopyButton
										disabled
										value="5000"
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="libsql-internal-host">Internal host</Label>
								<Input
									id="libsql-internal-host"
									enableCopyButton
									disabled
									value={data?.appName}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="libsql-namespaces">Namespaces</Label>
								<Select
									names="node"
									disabled
									defaultValue={
										data?.enableNamespaces
											? String(data?.enableNamespaces)
											: "false"
									}
								>
									<SelectTrigger id="libsql-namespaces" className="w-full">
										<SelectValue placeholder={"false"} />
									</SelectTrigger>
									<SelectContent>
										<SelectGroup>
											{["false", "true"].map((node) => (
												<SelectItem key={node} value={node}>
													{node.charAt(0).toUpperCase() + node.slice(1)}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							</div>

							<div className="flex flex-col gap-2 md:col-span-2">
								<Label htmlFor="libsql-internal-connection-url">
									Internal connection URL
								</Label>
								<ToggleVisibilityInput
									id="libsql-internal-connection-url"
									disabled
									value={`http://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:8080`}
								/>
							</div>
							<div className="flex flex-col gap-2 md:col-span-2">
								<Label htmlFor="libsql-internal-replication-url">
									Internal replication URL
								</Label>
								<ToggleVisibilityInput
									id="libsql-internal-replication-url"
									disabled
									value={`http://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:5001`}
								/>
							</div>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
