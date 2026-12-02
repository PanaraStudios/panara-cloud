"use client";

import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import {
	logDriverError,
	logDriverTrustError,
	SAFE_LOG_DRIVER_NAMES,
} from "@panara-cloud/backend/dockerSwarm";
import { useEffect, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/auth/errors";
import { useServiceSettings } from "../../use-service-settings";

const DRIVERS = ["json-file", "local", "none", "journald", "syslog"];

export const logDriverFormSchema = z.object({
	Name: z.string().optional(),
	Options: z
		.array(
			z.object({
				key: z.string(),
				value: z.string(),
			}),
		)
		.optional(),
});

interface LogDriverFormProps {
	id: string;
	type:
		| "postgres"
		| "mariadb"
		| "mongo"
		| "mysql"
		| "redis"
		| "application"
		| "libsql";
}

export const LogDriverForm = ({ id, type }: LogDriverFormProps) => {
	const [isLoading, setIsLoading] = useState(false);
	const { data, update } = useServiceSettings(id, type);
	const limited = data?.logDriversLimited !== false;
	const form = useForm<z.infer<typeof logDriverFormSchema>>({
		resolver: zodResolver(logDriverFormSchema),
		defaultValues: {
			Name: "",
			Options: [],
		},
	});
	const { fields, append, remove } = useFieldArray({
		control: form.control,
		name: "Options",
	});
	const driverName = form.watch("Name") ?? "";
	// Missing while the service is loading. A string afterwards, so a refresh
	// that does not change the saved driver leaves an unsaved edit in place.
	const storedDriverKey =
		data == null ? undefined : JSON.stringify(data.logDriverSwarm ?? null);

	useEffect(() => {
		if (storedDriverKey === undefined) return;
		const stored = JSON.parse(storedDriverKey) as {
			Name?: string;
			Options?: { key: string; value: string }[];
		} | null;
		if (!stored) {
			form.reset({ Name: "", Options: [] });
			return;
		}
		form.reset({
			Name: stored.Name ?? "",
			Options: (stored.Options ?? []).map(({ key, value }) => ({
				key,
				value,
			})),
		});
	}, [storedDriverKey, form]);

	const persistCleared = async () => {
		await update({ logDriverSwarm: null });
		form.reset({ Name: "", Options: [] });
		toast.success(
			"Log driver cleared. Docker's default applies on the next deploy.",
		);
	};

	const onSubmit = async (formData: z.infer<typeof logDriverFormSchema>) => {
		setIsLoading(true);
		try {
			const name = formData.Name?.trim() ?? "";
			const options = (formData.Options ?? [])
				.map((option) => ({
					key: option.key.trim(),
					value: option.value.trim(),
				}))
				.filter((option) => option.key || option.value);
			if (!name) {
				if (options.length > 0) {
					toast.error("Choose a log driver before setting options");
					return;
				}
				await persistCleared();
				return;
			}
			const problem = logDriverError({ Name: name, Options: options });
			if (problem) {
				toast.error(problem);
				return;
			}
			if (limited) {
				const limitedProblem = logDriverTrustError({
					Name: name,
					Options: options,
				});
				if (limitedProblem) {
					toast.error(limitedProblem);
					return;
				}
			}
			await update({
				logDriverSwarm: {
					Name: name,
					...(options.length > 0 ? { Options: options } : {}),
				},
			});
			toast.success("Log driver saved. It applies on the next deploy.");
		} catch (error) {
			toast.error(errorMessage(error));
		} finally {
			setIsLoading(false);
		}
	};

	return (
		<Form {...form}>
			<form
				method="post"
				onSubmit={form.handleSubmit(onSubmit)}
				className="space-y-4"
			>
				<FormField
					control={form.control}
					name="Name"
					render={({ field }) => (
						<FormItem className="space-y-2">
							<FormLabel>Driver</FormLabel>
							<FormDescription>
								{limited
									? "json-file, local and none are available here."
									: "Leave this empty to use the Docker daemon's log driver."}{" "}
								json-file with max-size and max-file rotates logs so they don't
								fill the disk.
							</FormDescription>
							<FormControl>
								<Input
									{...field}
									value={field.value ?? ""}
									placeholder="json-file"
									className="font-mono"
								/>
							</FormControl>
							<div className="flex flex-wrap gap-1">
								{(limited ? SAFE_LOG_DRIVER_NAMES : DRIVERS).map((driver) => (
									<Button
										key={driver}
										type="button"
										variant={driverName === driver ? "outline" : "ghost"}
										size="xs"
										autoIcon={false}
										aria-pressed={driverName === driver}
										onClick={() => field.onChange(driver)}
									>
										{driver}
									</Button>
								))}
							</div>
							<FormMessage />
						</FormItem>
					)}
				/>

				<div className="space-y-2">
					<FormLabel>Options</FormLabel>
					<FormDescription>
						One key and value per row, for example max-size and 10m.
					</FormDescription>
					<div className="space-y-2">
						{fields.map((field, index) => (
							<div key={field.id} className="flex gap-2">
								<FormField
									control={form.control}
									name={`Options.${index}.key`}
									render={({ field }) => (
										<FormItem className="flex-1 space-y-2">
											<FormControl>
												<Input {...field} placeholder="max-size" />
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
								<FormField
									control={form.control}
									name={`Options.${index}.value`}
									render={({ field }) => (
										<FormItem className="flex-1 space-y-2">
											<FormControl>
												<Input {...field} placeholder="10m" />
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => remove(index)}
								>
									Remove
								</Button>
							</div>
						))}
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => append({ key: "", value: "" })}
						>
							Add option
						</Button>
					</div>
				</div>

				<div className="flex justify-end gap-2">
					<Button
						type="button"
						variant="ghost"
						isLoading={isLoading}
						onClick={() => {
							setIsLoading(true);
							persistCleared()
								.catch((error) => {
									toast.error(errorMessage(error));
								})
								.finally(() => setIsLoading(false));
						}}
					>
						Clear
					</Button>
					<Button type="submit" isLoading={isLoading}>
						Save
					</Button>
				</div>
			</form>
		</Form>
	);
};
