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
	mysqlId: string;
}
export const ShowInternalMysqlCredentials = ({ mysqlId }: Props) => {
	const data = useDatabase(mysqlId);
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
								<Label htmlFor="mysql-user">User</Label>
								<Input
									id="mysql-user"
									enableCopyButton
									disabled
									value={data?.databaseUser}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mysql-database-name">Database name</Label>
								<Input
									id="mysql-database-name"
									enableCopyButton
									disabled
									value={data?.databaseName}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mysql-password">Password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="mysql-password"
										disabled
										value={data?.databasePassword}
									/>
									<UpdateDatabasePassword
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(mysqlId),
												password: newPassword,
												user: "user",
											});
											toast.success("Password changed");
										}}
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mysql-root-password">Root password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="mysql-root-password"
										disabled
										value={data?.databaseRootPassword}
									/>
									<UpdateDatabasePassword
										label="Root Password"
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(mysqlId),
												password: newPassword,
												user: "root",
											});
											toast.success("Root password changed");
										}}
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="mysql-internal-port-container">
									Internal port (container)
								</Label>
								<Input
									id="mysql-internal-port-container"
									enableCopyButton
									disabled
									value="3306"
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="mysql-internal-host">Internal host</Label>
								<Input
									id="mysql-internal-host"
									enableCopyButton
									disabled
									value={data?.appName}
								/>
							</div>

							<div className="flex flex-col gap-2 md:col-span-2">
								<Label htmlFor="mysql-internal-connection-url">
									Internal connection URL
								</Label>
								<ToggleVisibilityInput
									id="mysql-internal-connection-url"
									disabled
									value={`mysql://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:3306/${data?.databaseName}`}
								/>
							</div>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
