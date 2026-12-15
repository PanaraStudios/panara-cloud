"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { AddIcon, DeleteIcon, UploadIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient, authResult } from "@/lib/auth/client";
import { errorMessage } from "@/lib/auth/errors";
import { slugify } from "@/lib/organization";
import { resizeImage } from "@/utils/image-processing";
import { sanitizeSvg } from "@/utils/sanitize-svg";

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = "image/png,image/jpeg,image/webp,image/svg+xml";

/* The picked image as the data URL the organization keeps: an SVG cleaned
   of scripts, anything else scaled down to 256px. */
async function logoFrom(file: File) {
	if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name)) {
		const clean = sanitizeSvg(await file.text());
		if (!clean) throw new Error("That SVG can't be used. Try another image.");
		return clean;
	}
	return await resizeImage(file, 256);
}

/** "Add organization": a name and, if wanted, a logo. The instance admin
    opens it from the organization menu, from the account menu while there is
    one organization, or from Settings → General. A name and a logo are
    changed later in Settings → General. */
export function AddOrganization({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const picker = useRef<HTMLInputElement>(null);
	// The newest pick wins when two images are read at once.
	const pick = useRef(0);
	const [name, setName] = useState("");
	const [logo, setLogo] = useState("");
	const [fileName, setFileName] = useState("");
	const [reading, setReading] = useState(false);
	const [pending, setPending] = useState(false);
	const trimmed = name.trim();

	const choose = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > LOGO_MAX_BYTES) {
			toast.error("The image must be smaller than 2 MB");
			return;
		}
		const id = ++pick.current;
		setReading(true);
		try {
			const next = await logoFrom(file);
			if (id !== pick.current) return;
			setLogo(next);
			setFileName(file.name);
		} catch (error) {
			if (id === pick.current) {
				toast.error(errorMessage(error) || "That image can't be used");
			}
		} finally {
			if (id === pick.current) setReading(false);
		}
	};

	const create = async () => {
		if (!trimmed || reading) return;
		setPending(true);
		try {
			await authResult(
				authClient.organization.create({
					name: trimmed,
					slug: slugify(trimmed),
					logo: logo || undefined,
				}),
			);
			toast.success(`${trimmed} created`);
			onOpenChange(false);
		} catch (error) {
			toast.error(errorMessage(error) || "Couldn't create the organization");
		} finally {
			setPending(false);
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!pending) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Add organization</DialogTitle>
					<DialogDescription>
						Its own projects, servers and members on this panel.
					</DialogDescription>
				</DialogHeader>
				<form
					method="post"
					className="flex flex-col gap-5"
					onSubmit={(event) => {
						event.preventDefault();
						void create();
					}}
				>
					<div className="flex flex-col gap-2">
						<Label htmlFor="new-organization-name">Name</Label>
						<Input
							id="new-organization-name"
							autoFocus
							autoComplete="organization"
							placeholder="Acme Inc."
							value={name}
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<span className="font-medium text-sm">
							Logo{" "}
							<span className="font-normal text-muted-foreground">
								(optional)
							</span>
						</span>
						<div className="flex items-center gap-3">
							<span
								aria-hidden="true"
								className="icon-tile size-12 shrink-0 overflow-hidden rounded-xl font-semibold text-base"
							>
								{logo ? (
									<img src={logo} alt="" className="size-full object-cover" />
								) : (
									(trimmed[0]?.toUpperCase() ?? "?")
								)}
							</span>
							<div className="flex min-w-0 flex-col items-start gap-1.5">
								<div className="flex items-center gap-2">
									<Button
										type="button"
										variant="outline"
										size="sm"
										isLoading={reading}
										disabled={pending}
										onClick={() => picker.current?.click()}
									>
										<UploadIcon data-icon="inline-start" />
										{logo ? "Replace image" : "Upload image"}
									</Button>
									{logo ? (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={pending}
											onClick={() => {
												pick.current++;
												setReading(false);
												setLogo("");
												setFileName("");
											}}
										>
											<DeleteIcon data-icon="inline-start" />
											Remove
										</Button>
									) : null}
								</div>
								<p className="max-w-full truncate text-[13px] text-muted-foreground">
									{fileName || "PNG, JPEG, WebP or SVG, up to 2 MB."}
								</p>
							</div>
							<input
								ref={picker}
								type="file"
								accept={LOGO_TYPES}
								className="hidden"
								onChange={(event) => {
									const file = event.target.files?.[0];
									event.target.value = "";
									void choose(file);
								}}
							/>
						</div>
					</div>
					<DialogFooter>
						<DialogClose render={<Button type="button" variant="outline" />}>
							Cancel
						</DialogClose>
						<Button
							type="submit"
							isLoading={pending}
							disabled={!trimmed || reading}
						>
							<AddIcon data-icon="inline-start" />
							Create organization
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
