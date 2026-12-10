"use client";

import { api } from "@panara-cloud/backend/api";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { TypeToConfirmDialog } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { serviceUrl } from "@/lib/navigation";
import { usePermissions } from "@/lib/permissions";
import { useRouter } from "@/lib/router";
import { FormNote, FormSection } from "../../application/form-kit";
import { composeIdOf, useCompose } from "../use-compose";

interface Props {
	composeId: string;
}

export const FreshVolumes = ({ composeId }: Props) => {
	const router = useRouter();
	const [isOpen, setIsOpen] = useState(false);
	const permissions = usePermissions();
	const canDeploy = permissions?.deployment.create ?? false;
	const data = useCompose(composeId);
	const deployCompose = useMutation(api.compose.deploy.deploy);

	const expectedName = `${data?.name}/${data?.appName}`;
	const isRunning = data?.composeStatus === "running";

	const deploy = async () => {
		try {
			await deployCompose({
				composeId: composeIdOf(composeId),
				freshVolumes: true,
			});
		} catch (caught) {
			toast.error("Couldn't deploy the compose", {
				description: errorMessage(caught),
			});
			throw caught;
		}
		toast.success("Compose deployed with fresh volumes");
		if (data) {
			router.push(
				serviceUrl(
					{
						projectId: data.environment.projectId,
						environmentId: data.environmentId,
						kind: "compose",
						id: composeId,
					},
					"deployments",
				),
			);
		}
	};

	if (!canDeploy || data?.composeType !== "docker-compose") return null;

	return (
		<FormSection
			title="Deploy with fresh volumes"
			description="Wipes every volume of this stack and redeploys from a clean state. Databases, uploads and caches are lost."
			actions={
				<Button
					variant="outline"
					className="text-destructive hover:text-destructive"
					disabledReason={isRunning ? "A deployment is running" : undefined}
					onClick={() => setIsOpen(true)}
				>
					Deploy with fresh volumes
				</Button>
			}
		>
			{isRunning ? (
				<FormNote>
					A deployment is running. Wait for it to finish, then try again.
				</FormNote>
			) : null}
			<TypeToConfirmDialog
				open={isOpen}
				onOpenChange={setIsOpen}
				title="Deploy with fresh volumes?"
				description="Stops the stack, deletes every volume and its data, then redeploys with empty volumes. This cannot be undone."
				phrase={expectedName}
				confirmLabel="Wipe volumes and deploy"
				onConfirm={deploy}
			/>
		</FormSection>
	);
};
