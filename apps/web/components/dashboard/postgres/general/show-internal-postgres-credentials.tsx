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
	postgresId: string;
}
export const ShowInternalPostgresCredentials = ({ postgresId }: Props) => {
	const data = useDatabase(postgresId);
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
								<Label htmlFor="postgres-user">User</Label>
								<Input
									id="postgres-user"
									enableCopyButton
									disabled
									value={data?.databaseUser}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="postgres-database-name">Database name</Label>
								<Input
									id="postgres-database-name"
									enableCopyButton
									disabled
									value={data?.databaseName}
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="postgres-password">Password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="postgres-password"
										value={data?.databasePassword}
										disabled
									/>
									<UpdateDatabasePassword
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(postgresId),
												password: newPassword,
											});
											toast.success("Password changed");
										}}
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="postgres-internal-port-container">
									Internal port (container)
								</Label>
								<Input
									id="postgres-internal-port-container"
									enableCopyButton
									disabled
									value="5432"
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="postgres-internal-host">Internal host</Label>
								<Input
									id="postgres-internal-host"
									enableCopyButton
									disabled
									value={data?.appName}
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="postgres-internal-connection-url">
									Internal connection URL
								</Label>
								<ToggleVisibilityInput
									id="postgres-internal-connection-url"
									disabled
									value={`postgresql://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:5432/${data?.databaseName}`}
								/>
							</div>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
// ReplyError: MISCONF Redis is configured to save RDB snapshots, but it's currently unable to persist to disk. Commands that may modify the data set are disabled, because this instance is configured to report errors during writes if RDB snapshotting fails (stop-w
