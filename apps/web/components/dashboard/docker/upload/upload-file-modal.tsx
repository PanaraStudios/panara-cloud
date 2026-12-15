"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { FileIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Dropzone } from "@/components/ui/dropzone";
import { Form } from "@/components/ui/form";
import { FieldBlock, FormSaveError, TextField } from "@/components/ui-kit/form";
import { errorMessage } from "@/lib/auth/errors";
import { formatBytes } from "@/lib/requests";
import {
	fileToBase64,
	joinPath,
	MAX_UPLOAD_BYTES,
	useFilesSession,
} from "../files/use-files-session";

const schema = z.object({
	file: z
		.instanceof(File, { message: "Choose a file to upload" })
		.nullable()
		.refine((file) => file !== null, "Choose a file to upload")
		.refine(
			(file) => !file || file.size <= MAX_UPLOAD_BYTES,
			"Choose a file of 10 MB or less",
		),
	destinationPath: z
		.string()
		.min(1, "Enter where the file goes, such as /app/config.json")
		.regex(
			/^[a-zA-Z0-9.\-_/]+$/,
			"Use letters, digits, dots, dashes, underscores and slashes",
		),
});

type Values = z.input<typeof schema>;
type Parsed = z.output<typeof schema>;

const DEFAULTS: Values = { file: null, destinationPath: "/" };

const FORM_ID = "upload-file-form";

interface Props {
	containerId: string;
	serverId?: string;
	children?: React.ReactNode;
}

export const UploadFileModal = ({ children, containerId, serverId }: Props) => {
	const [open, setOpen] = useState(false);

	const [isLoading, setIsLoading] = useState(false);
	const target = useMemo(
		() => ({ type: "container" as const, containerId }),
		[containerId],
	);
	const files = useFilesSession(target, serverId, open);

	// An existing directory receives the file under its own name, like
	// `docker cp` does; anything else is the file's full path.
	const uploadFile = async (values: {
		file: File;
		destinationPath: string;
	}) => {
		if (values.file.size > MAX_UPLOAD_BYTES) {
			throw new Error("Files larger than 10 MB can't be uploaded here");
		}
		const destination = values.destinationPath.startsWith("/")
			? values.destinationPath
			: `/${values.destinationPath}`;
		const isDirectory =
			destination.endsWith("/") ||
			(await files.list(destination).then(
				() => true,
				() => false,
			));
		await files.write(
			isDirectory ? joinPath(destination, values.file.name) : destination,
			await fileToBase64(values.file),
			"base64",
		);
	};

	const [error, setError] = useState<string | null>(null);
	const form = useForm<Values, unknown, Parsed>({
		resolver: standardSchemaResolver(schema),
		defaultValues: DEFAULTS,
		mode: "onSubmit",
		reValidateMode: "onChange",
	});

	const onSubmit = async (values: Parsed) => {
		setIsLoading(true);
		setError(null);
		try {
			await uploadFile({
				file: values.file,
				destinationPath: values.destinationPath,
			});
			toast.success("File uploaded");
			setOpen(false);
			form.reset(DEFAULTS);
		} catch (caught) {
			const message =
				errorMessage(caught) || "Failed to upload file to container";
			setError(message);
			toast.error("Couldn't upload the file", { description: message });
		} finally {
			setIsLoading(false);
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) {
					form.reset(DEFAULTS);
					setError(null);
				}
			}}
		>
			<DialogTrigger
				role="menuitem"
				render={
					<DropdownMenuItem
						className="w-full cursor-pointer space-x-3"
						closeOnClick={false}
					/>
				}
				nativeButton={false}
			>
				{children}
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Upload file</DialogTitle>
					<DialogDescription>
						Puts a file into the container's filesystem, up to 10 MB.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						method="post"
						id={FORM_ID}
						noValidate
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex flex-col gap-5"
					>
						<FieldBlock
							control={form.control}
							name="file"
							label="File"
							wrapControl={false}
						>
							{(field) =>
								field.value instanceof File ? (
									<div className="flex min-w-0 items-center gap-2">
										<FileIcon className="size-4 shrink-0 text-muted-foreground" />
										<span className="min-w-0 flex-1 truncate text-sm">
											{field.value.name}
											<span className="text-muted-foreground">
												{" "}
												· {formatBytes(field.value.size)}
											</span>
										</span>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											onClick={() => field.onChange(null)}
										>
											Remove
										</Button>
									</div>
								) : (
									<Dropzone
										ref={field.ref}
										dropMessage="Drop a file here or click to choose one"
										onChange={(chosen) => field.onChange(chosen?.[0] ?? null)}
										classNameWrapper="rounded-lg border border-dashed bg-transparent bg-none py-0 shadow-none ring-0"
										classNameContent="h-24 [&_span]:text-sm"
									/>
								)
							}
						</FieldBlock>
						<TextField
							control={form.control}
							name="destinationPath"
							label="Destination path"
							mono
							placeholder="/app/config.json"
							hint="A folder keeps the file's own name; any other path is the file's new full path."
						/>
						<FormSaveError error={error} label="Couldn't upload the file." />
					</form>
				</Form>
				<DialogFooter>
					<Button type="button" variant="ghost" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					<Button type="submit" form={FORM_ID} isLoading={isLoading}>
						Upload file
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
