"use client";

import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import {
	classifyStoredHealthCheckTest,
	normalizeSwarmHealthCheck,
} from "@panara-cloud/backend/dockerSwarm";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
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
import { useServiceSettings } from "../../use-service-settings";

const optionalNumber = z
	.union([z.string(), z.number()])
	.transform((val) => (val === "" ? undefined : Number(val)))
	.optional();

export const healthCheckFormSchema = z.object({
	Test: z.array(z.string()).optional(),
	Interval: optionalNumber,
	Timeout: optionalNumber,
	StartPeriod: optionalNumber,
	Retries: optionalNumber,
});

interface HealthCheckFormProps {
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

export const HealthCheckForm = ({ id, type }: HealthCheckFormProps) => {
	const [isLoading, setIsLoading] = useState(false);

	const { data, update } = useServiceSettings(id, type);

	const form = useForm<any>({
		resolver: zodResolver(healthCheckFormSchema),
		defaultValues: {
			Test: [],
			Interval: undefined,
			Timeout: undefined,
			StartPeriod: undefined,
			Retries: undefined,
		},
	});

	const testCommands = form.watch("Test") || [];
	const testPreview = (() => {
		try {
			return {
				test: normalizeSwarmHealthCheck({ Test: testCommands })?.Test,
				error: null as string | null,
			};
		} catch (error) {
			return {
				test: undefined,
				error: error instanceof Error ? error.message : "Invalid health check",
			};
		}
	})();

	// A check saved before 0.1.11 deploys as stored, which may not be what the
	// preview of a save shows.
	const storedTest = data?.healthCheckSwarm?.Test;
	const stored =
		storedTest && JSON.stringify(storedTest) === JSON.stringify(testCommands)
			? classifyStoredHealthCheckTest(storedTest)
			: undefined;
	const storedNote = (() => {
		switch (stored?.kind) {
			case "legacy":
				return testPreview.error
					? "Not run now. Fix it to turn it on."
					: "Not run now; saving turns it on.";
			case "invalid":
				return `Deployed as saved, ${JSON.stringify(storedTest)}.`;
			case "reshaped":
				return `Deployed as saved, ${JSON.stringify(storedTest)}; saving changes it.`;
			default:
				return null;
		}
	})();

	useEffect(() => {
		if (data?.healthCheckSwarm) {
			const hc = data.healthCheckSwarm;
			form.reset({
				Test: hc.Test || [],
				Interval: hc.Interval,
				Timeout: hc.Timeout,
				StartPeriod: hc.StartPeriod,
				Retries: hc.Retries,
			});
		}
	}, [data, form]);

	const onSubmit = async (formData: z.infer<typeof healthCheckFormSchema>) => {
		setIsLoading(true);
		try {
			const normalized = normalizeSwarmHealthCheck(formData);
			await update({
				healthCheckSwarm: normalized ?? null,
			});

			toast.success("Health check updated successfully");
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Error updating health check",
			);
		} finally {
			setIsLoading(false);
		}
	};

	const addTestCommand = () => {
		form.setValue("Test", [...testCommands, ""]);
	};

	const updateTestCommand = (index: number, value: string) => {
		const newCommands = [...testCommands];
		newCommands[index] = value;
		form.setValue("Test", newCommands);
	};

	const removeTestCommand = (index: number) => {
		form.setValue(
			"Test",
			testCommands.filter((_: string, i: number) => i !== index),
		);
	};

	return (
		<Form {...form}>
			<form
				method="post"
				onSubmit={form.handleSubmit(onSubmit)}
				className="space-y-4"
			>
				<div className="space-y-2">
					<FormLabel>Test commands</FormLabel>
					<FormDescription>
						One array item per field, a JSON array pasted into one field, or a
						single shell command. CMD, CMD-SHELL and NONE are accepted. Example:
						["CMD-SHELL", "curl -f http://localhost:3000/health"]
					</FormDescription>
					{storedNote && (
						<p
							className={
								stored?.kind === "legacy"
									? "text-sm text-warning"
									: "text-muted-foreground text-sm"
							}
						>
							{storedNote}
						</p>
					)}
					{testPreview.error ? (
						<p className="text-destructive text-sm">{testPreview.error}</p>
					) : testPreview.test ? (
						<p className="text-muted-foreground text-sm">
							{storedNote ? "Saving runs" : "Docker runs"}{" "}
							<span className="font-mono">
								{JSON.stringify(testPreview.test)}
							</span>
						</p>
					) : (
						<p className="text-muted-foreground text-sm">
							Leave the command empty to keep the image's own health check.
						</p>
					)}
					<div className="space-y-2">
						{testCommands.map((cmd: string, index: number) => (
							<div key={index} className="flex gap-2">
								<Input
									value={cmd}
									onChange={(e) => updateTestCommand(index, e.target.value)}
									placeholder={
										index === 0
											? "CMD-SHELL"
											: "curl -f http://localhost:3000/health"
									}
								/>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => removeTestCommand(index)}
								>
									Remove
								</Button>
							</div>
						))}
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={addTestCommand}
						>
							Add command
						</Button>
					</div>
				</div>

				<FormField
					control={form.control}
					name="Interval"
					render={({ field }) => (
						<FormItem className="space-y-2">
							<FormLabel>Interval (nanoseconds)</FormLabel>
							<FormControl>
								<Input
									type="number"
									placeholder="10000000000"
									{...field}
									value={field.value ?? ""}
								/>
							</FormControl>
							<FormDescription>
								Time between health checks (e.g., 10000000000 for 10 seconds)
							</FormDescription>
							<FormMessage />
						</FormItem>
					)}
				/>

				<FormField
					control={form.control}
					name="Timeout"
					render={({ field }) => (
						<FormItem className="space-y-2">
							<FormLabel>Timeout (nanoseconds)</FormLabel>
							<FormControl>
								<Input
									type="number"
									placeholder="10000000000"
									{...field}
									value={field.value ?? ""}
								/>
							</FormControl>
							<FormDescription>
								Maximum time to wait for health check response
							</FormDescription>
							<FormMessage />
						</FormItem>
					)}
				/>

				<FormField
					control={form.control}
					name="StartPeriod"
					render={({ field }) => (
						<FormItem className="space-y-2">
							<FormLabel>Start period (nanoseconds)</FormLabel>
							<FormControl>
								<Input
									type="number"
									placeholder="10000000000"
									{...field}
									value={field.value ?? ""}
								/>
							</FormControl>
							<FormDescription>
								Initial grace period before health checks begin
							</FormDescription>
							<FormMessage />
						</FormItem>
					)}
				/>

				<FormField
					control={form.control}
					name="Retries"
					render={({ field }) => (
						<FormItem className="space-y-2">
							<FormLabel>Retries</FormLabel>
							<FormControl>
								<Input
									type="number"
									placeholder="3"
									{...field}
									value={field.value ?? ""}
								/>
							</FormControl>
							<FormDescription>
								Number of consecutive failures needed to consider container
								unhealthy
							</FormDescription>
							<FormMessage />
						</FormItem>
					)}
				/>

				<div className="flex justify-end gap-2">
					<Button
						type="button"
						variant="ghost"
						onClick={() => {
							form.reset({
								Test: [],
								Interval: undefined,
								Timeout: undefined,
								StartPeriod: undefined,
								Retries: undefined,
							});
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
