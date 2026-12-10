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
	mongoId: string;
}
export const ShowInternalMongoCredentials = ({ mongoId }: Props) => {
	const data = useDatabase(mongoId);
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
								<Label htmlFor="mongo-user">User</Label>
								<Input
									id="mongo-user"
									enableCopyButton
									disabled
									value={data?.databaseUser}
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="mongo-password">Password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="mongo-password"
										disabled
										value={data?.databasePassword}
									/>
									<UpdateDatabasePassword
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(mongoId),
												password: newPassword,
											});
											toast.success("Password changed");
										}}
									/>
								</div>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="mongo-internal-port-container">
									Internal port (container)
								</Label>
								<Input
									id="mongo-internal-port-container"
									enableCopyButton
									disabled
									value="27017"
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="mongo-internal-host">Internal host</Label>
								<Input
									id="mongo-internal-host"
									enableCopyButton
									disabled
									value={data?.appName}
								/>
							</div>

							<div className="flex flex-col gap-2 md:col-span-2">
								<Label htmlFor="mongo-internal-connection-url">
									Internal connection URL
								</Label>
								<ToggleVisibilityInput
									id="mongo-internal-connection-url"
									disabled
									value={`mongodb://${data?.databaseUser}:${data?.databasePassword}@${data?.appName}:27017/?authSource=admin${data?.replicaSets ? "" : "&directConnection=true"}`}
								/>
							</div>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
