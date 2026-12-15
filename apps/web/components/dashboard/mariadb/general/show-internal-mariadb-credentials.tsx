"use client";

import { api } from "@panara-cloud/backend/api";
import { useAction } from "convex/react";
import { toast } from "sonner";
import {
	databaseId,
	useDatabase,
} from "@/components/dashboard/database/use-database";
import { ToggleVisibilityInput } from "@/components/shared/toggle-visibility-input";
import { UpdateDatabasePassword } from "@/components/shared/update-database-password";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Props {
	mariadbId: string;
}
export const ShowInternalMariadbCredentials = ({ mariadbId }: Props) => {
	const data = useDatabase(mariadbId);
	const changePassword = useAction(api.databases.passwords.changePassword);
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
								<Label htmlFor="mariadb-user">User</Label>
								<Input
									id="mariadb-user"
									enableCopyButton
									disabled
									value={data?.databaseUser}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mariadb-database-name">Database name</Label>
								<Input
									id="mariadb-database-name"
									enableCopyButton
									disabled
									value={data?.databaseName}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mariadb-password">Password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="mariadb-password"
										disabled
										value={data?.databasePassword}
									/>
									<UpdateDatabasePassword
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(mariadbId),
												password: newPassword,
												user: "user",
											});
											toast.success("Password changed");
										}}
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mariadb-root-password">Root password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="mariadb-root-password"
										disabled
										value={data?.databaseRootPassword}
									/>
									<UpdateDatabasePassword
										label="Root Password"
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(mariadbId),
												password: newPassword,
												user: "root",
											});
											toast.success("Root password changed");
										}}
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mariadb-internal-port-container">
									Internal port (container)
								</Label>
								<Input
									id="mariadb-internal-port-container"
									enableCopyButton
									disabled
									value="3306"
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="mariadb-internal-host">Internal host</Label>
								<Input
									id="mariadb-internal-host"
									enableCopyButton
									disabled
									value={data?.appName}
								/>
							</div>

							<div className="flex flex-col gap-2 md:col-span-2">
								<Label htmlFor="mariadb-internal-connection-url">
									Internal connection URL
								</Label>
								<ToggleVisibilityInput
									id="mariadb-internal-connection-url"
									disabled
									value={`mariadb://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:3306/${data?.databaseName}`}
								/>
							</div>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
