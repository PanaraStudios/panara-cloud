"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import {
	classifyStoredHealthCheckTest,
	normalizeSwarmHealthCheck,
} from "@panara-cloud/backend/dockerSwarm";
import { useForm, useWatch } from "react-hook-form";
import { FieldRow, TextField } from "@/components/ui-kit/form";
import {
	type HealthCheckValues,
	healthCheckDraft,
	healthCheckInput,
	healthCheckSchema,
	healthCheckValues,
	isSwarmSettingSet,
} from "@/lib/swarm-settings-form";
import {
	type SwarmFormProps,
	SwarmSection,
	useStoredValues,
	useSwarmSave,
	useSwarmSettings,
	ValueRows,
} from "./kit";

const EMPTY = healthCheckValues(null);

export const HealthCheckForm = (props: SwarmFormProps) => {
	const { data, update } = useSwarmSettings(props);
	const storedCheck = data?.healthCheckSwarm;
	const stored = healthCheckValues(storedCheck);
	const form = useForm<HealthCheckValues>({
		defaultValues: stored,
		resolver: standardSchemaResolver(healthCheckSchema),
		mode: "onSubmit",
		reValidateMode: "onChange",
	});
	useStoredValues(form, stored);
	const save = useSwarmSave({
		section: "health-check",
		form,
		update,
		patch: (values) => ({ healthCheckSwarm: healthCheckInput(values) }),
	});

	const test = useWatch({ control: form.control, name: "test" });
	const testCommands = (test ?? []).map((row) => row.value);
	const preview = (() => {
		try {
			return {
				test: normalizeSwarmHealthCheck(
					healthCheckDraft({ ...EMPTY, test: test ?? [] }),
				)?.Test,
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
	const storedTest = storedCheck?.Test;
	const kind =
		storedTest && JSON.stringify(storedTest) === JSON.stringify(testCommands)
			? classifyStoredHealthCheckTest(storedTest).kind
			: undefined;
	const storedNote =
		kind === "legacy"
			? preview.error
				? "Not run now. Fix it to turn it on."
				: "Not run now; saving turns it on."
			: kind === "invalid"
				? `Deployed as saved, ${JSON.stringify(storedTest)}.`
				: kind === "reshaped"
					? `Deployed as saved, ${JSON.stringify(storedTest)}; saving changes it.`
					: null;

	return (
		<SwarmSection
			section="health-check"
			form={form}
			isSet={isSwarmSettingSet(storedCheck)}
			empty={EMPTY}
			save={save}
		>
			<div className="flex min-w-0 flex-col gap-2">
				<ValueRows
					control={form.control}
					name="test"
					label="Test"
					rowLabel="Test item"
					optional
					mono
					placeholder={(index) =>
						index === 0 ? "CMD-SHELL" : "curl -f http://localhost:3000/health"
					}
					hint={
						<>
							One array item per row, a JSON array pasted into one row, or a
							single shell command. CMD, CMD-SHELL and NONE are accepted, for
							example{" "}
							<code className="font-mono">
								["CMD-SHELL", "curl -f http://localhost:3000/health"]
							</code>
							.
						</>
					}
					addLabel="Add command"
				/>
				{storedNote ? (
					<p
						className={
							kind === "legacy"
								? "text-[13px] text-warning leading-snug"
								: "text-[13px] text-muted-foreground leading-snug"
						}
					>
						{storedNote}
					</p>
				) : null}
				{preview.error ? (
					<p className="text-[13px] text-destructive leading-snug">
						{preview.error}
					</p>
				) : preview.test ? (
					<p className="text-[13px] text-muted-foreground leading-snug">
						{storedNote ? "Saving runs" : "Docker runs"}{" "}
						<span className="font-mono">{JSON.stringify(preview.test)}</span>
					</p>
				) : (
					<p className="text-[13px] text-muted-foreground leading-snug">
						Leave the command empty to keep the image's own health check.
					</p>
				)}
			</div>
			<FieldRow>
				<TextField
					control={form.control}
					name="interval"
					label="Interval (seconds)"
					optional
					inputMode="decimal"
					hint="Time between checks."
				/>
				<TextField
					control={form.control}
					name="timeout"
					label="Timeout (seconds)"
					optional
					inputMode="decimal"
					hint="How long one check may take."
				/>
			</FieldRow>
			<FieldRow>
				<TextField
					control={form.control}
					name="startPeriod"
					label="Start period (seconds)"
					optional
					inputMode="decimal"
					hint="Time to start up before failed checks count."
				/>
				<TextField
					control={form.control}
					name="retries"
					label="Retries"
					optional
					inputMode="numeric"
					hint="Failed checks in a row that mark the container unhealthy."
				/>
			</FieldRow>
		</SwarmSection>
	);
};
