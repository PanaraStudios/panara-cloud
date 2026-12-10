"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { api } from "@panara-cloud/backend/api";
import type { Id } from "@panara-cloud/backend/dataModel";
import { useAction } from "convex/react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { Textarea } from "@/components/ui/textarea";
import { FieldBlock, SectionActions } from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { previewedImport, type ReviewedTemplate } from "@/lib/template-import";
import { FormSection } from "../../form-kit";
import { ImportReviewDialog } from "./import-review";

const schema = z.object({
	base64: z.string().trim().min(1, "Paste the bundle to load"),
});

type Values = z.infer<typeof schema>;

interface Props {
	composeId: string;
}

/** Compose › Advanced › Import: load a base64 bundle, review it, then import
    it over this stack's environment, mounts and domains. */
export const ShowImport = ({ composeId }: Props) => {
	const [template, setTemplate] = useState<ReviewedTemplate | null>(null);
	const [reviewing, setReviewing] = useState(false);
	const [loading, setLoading] = useState(false);
	const [importing, setImporting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const processTemplate = useAction(api.compose.templates.processTemplate);
	const importTemplate = useAction(api.compose.templates.importTemplate);

	const form = useForm<Values>({
		defaultValues: { base64: "" },
		resolver: standardSchemaResolver(schema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	// The bundle is sent as pasted, as before.
	const load = async () => {
		const base64 = form.getValues("base64");
		setLoading(true);
		setError(null);
		try {
			setTemplate(
				await processTemplate({
					composeId: composeId as Id<"compose">,
					base64,
				}),
			);
			setReviewing(true);
		} catch (caught) {
			const message = errorMessage(caught);
			setError(message);
			toast.error("Couldn't load the bundle", { description: message });
		} finally {
			setLoading(false);
		}
	};

	const runImport = async () => {
		const base64 = form.getValues("base64");
		setImporting(true);
		try {
			await importTemplate({
				composeId: composeId as Id<"compose">,
				base64,
				...previewedImport(template),
			});
			toast.success("Bundle imported");
			setReviewing(false);
			form.reset({ base64: "" });
		} catch (caught) {
			toast.error("Couldn't import the bundle", {
				description: errorMessage(caught),
			});
		} finally {
			setImporting(false);
		}
	};

	return (
		<FormSection
			title="Import"
			description="Load a base64 bundle. Importing replaces this service's environment variables, mounts and domains, with newly generated passwords and keys."
		>
			<Form {...form}>
				<form
					method="post"
					noValidate
					onSubmit={form.handleSubmit(load)}
					className="flex flex-col gap-5"
				>
					<FieldBlock
						control={form.control}
						name="base64"
						label="Bundle (base64)"
						hint="A compose file with its config files, as another Panara Cloud exports it. You review it before anything changes."
					>
						{(field) => (
							<Textarea
								{...field}
								spellCheck={false}
								className="min-h-32 font-mono text-[13px] md:text-[13px]"
							/>
						)}
					</FieldBlock>
					<SectionActions error={error} failureLabel="Couldn't load it.">
						<Button type="submit" variant="outline" isLoading={loading}>
							Load bundle
						</Button>
					</SectionActions>
				</form>
			</Form>
			<ImportReviewDialog
				open={reviewing}
				onOpenChange={setReviewing}
				template={template}
				importing={importing}
				onImport={() => void runImport()}
				description="This replaces the service's environment variables, mounts and domains with what is shown here, including the new passwords and keys. A database that already holds data keeps its old password, so copy the old values into the environment before you deploy."
			/>
		</FormSection>
	);
};
