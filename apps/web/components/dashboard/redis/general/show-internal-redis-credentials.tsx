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
	redisId: string;
}
export const ShowInternalRedisCredentials = ({ redisId }: Props) => {
	const data = useDatabase(redisId);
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
								<Label htmlFor="redis-user">User</Label>
								<Input
									id="redis-user"
									enableCopyButton
									disabled
									value="default"
								/>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="redis-password">Password</Label>
								<div className="flex items-center gap-2">
									<ToggleVisibilityInput
										id="redis-password"
										value={data?.databasePassword}
										disabled
									/>
									<UpdateDatabasePassword
										onUpdatePassword={async (newPassword) => {
											await changePassword({
												databaseId: databaseId(redisId),
												password: newPassword,
											});
											toast.success("Password changed");
										}}
									/>
								</div>
							</div>
							<div className="flex flex-col gap-2">
								<Label htmlFor="redis-internal-port-container">
									Internal port (container)
								</Label>
								<Input
									id="redis-internal-port-container"
									enableCopyButton
									disabled
									value="6379"
								/>
							</div>

							<div className="flex flex-col gap-2">
								<Label htmlFor="redis-internal-host">Internal host</Label>
								<Input
									id="redis-internal-host"
									enableCopyButton
									disabled
									value={data?.appName}
								/>
							</div>

							<div className="flex flex-col gap-2 md:col-span-2">
								<Label htmlFor="redis-internal-connection-url">
									Internal connection URL
								</Label>
								<ToggleVisibilityInput
									id="redis-internal-connection-url"
									disabled
									value={`redis://default:${data?.databasePassword}@${data?.appName}:6379`}
								/>
							</div>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
