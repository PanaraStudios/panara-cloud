"use client";

import { Accordion } from "@base-ui/react/accordion";
import { useState } from "react";
import {
	ArrowRightIcon,
	BackupIcon,
	BranchIcon,
	CheckIcon,
	ChevronDownIcon,
	CloseIcon,
	type IconType,
	InternetIcon,
	LockIcon,
	MailIcon,
	NetworkIcon,
	ProtectedIcon,
} from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import { IconTile, type Tone, toneClass } from "@/components/ui-kit/callout";
import Link from "@/lib/router/link";
import { cn } from "@/lib/utils";
import {
	type PanelSetup,
	type SetupStep,
	type SetupStepId,
	usePanelSetup,
	usePanelSetupStatus,
} from "./use-panel-setup";

const DISMISSED_KEY = "panara-cloud-setup-checklist-dismissed";

const readDismissed = () => {
	if (typeof window === "undefined") return false;
	try {
		return window.localStorage.getItem(DISMISSED_KEY) === "true";
	} catch {
		return false;
	}
};

type Facts = PanelSetup["facts"];

/* What each step is for and the name of its action, in the words of the
   setup screen. */
const stepCopy: Record<
	SetupStepId,
	{
		icon: IconType;
		detail: (facts: Facts) => string;
		action: (facts: Facts) => string;
	}
> = {
	domain: {
		icon: InternetIcon,
		detail: () =>
			"Where people open Panara Cloud, over HTTPS with a Let's Encrypt certificate. Point the domain's DNS A record at this server first.",
		action: () => "Set the domain",
	},
	"server-ip": {
		icon: NetworkIcon,
		detail: () =>
			"The public address this panel advertises, in database connection strings and DNS hints.",
		action: () => "Set server IP",
	},
	"direct-port": {
		icon: LockIcon,
		detail: () =>
			"Once the panel opens on its domain, stop serving it unencrypted on its port too.",
		action: () => "Review direct access",
	},
	email: {
		icon: MailIcon,
		detail: () =>
			"Connect an email provider so invitations, verification and password resets are emailed. Without one they are links you copy.",
		action: () => "Connect email",
	},
	"two-factor": {
		icon: ProtectedIcon,
		detail: () =>
			"This account controls every server and project on the instance. Add a second step to its sign-in.",
		action: () => "Turn on two-factor",
	},
	backups: {
		icon: BackupIcon,
		detail: (facts) =>
			facts.hasStorage
				? "Archive the panel's data, settings and certificates on a schedule, so this installation can be restored. Your S3 storage is ready for it."
				: "Archive the panel's data, settings and certificates on a schedule, so this installation can be restored. It needs S3 storage first.",
		action: (facts) =>
			facts.hasStorage ? "Schedule a backup" : "Add S3 storage",
	},
	git: {
		icon: BranchIcon,
		detail: () =>
			"Connect GitHub, GitLab, Bitbucket or Gitea so apps deploy from your repositories on every push.",
		action: () => "Connect Git",
	},
};

/** The panel setup steps on Projects, for the instance administrator, until
    the required ones are done or it is dismissed. */
export function SetupChecklist() {
	const status = usePanelSetupStatus();
	const [dismissed, setDismissed] = useState(readDismissed);
	if (!status?.isInstanceAdmin || dismissed) return null;
	return (
		<Checklist
			completed={status.completedAt !== null}
			onDismiss={() => {
				setDismissed(true);
				try {
					window.localStorage.setItem(DISMISSED_KEY, "true");
				} catch {}
			}}
		/>
	);
}

function Checklist({
	completed,
	onDismiss,
}: {
	completed: boolean;
	onDismiss: () => void;
}) {
	const setup = usePanelSetup();
	if (setup.isLoading) return null;
	if (completed && !setup.requiredRemaining) return null;
	// The next thing to do starts open: a required step before an optional one.
	const next =
		setup.steps.find((step) => !step.done && !step.optional) ??
		setup.steps.find((step) => !step.done);
	return (
		<section className="flex min-w-0 flex-col gap-3">
			<div className="flex min-h-8 items-center gap-2">
				<h2 className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 font-semibold text-[15px]">
					Finish setting up this panel
					<span className="font-normal text-muted-foreground text-sm">
						{setup.doneCount} of {setup.steps.length} done
					</span>
				</h2>
				<Button variant="ghost" size="sm" onClick={onDismiss}>
					<CloseIcon data-icon="inline-start" />
					Dismiss
				</Button>
			</div>
			<Accordion.Root
				defaultValue={next ? [next.id] : []}
				className="flex flex-col gap-1.5 rounded-2xl border border-border bg-card p-1.5 shadow-card"
			>
				{setup.steps.map((step) => (
					<StepRow key={step.id} step={step} facts={setup.facts} />
				))}
			</Accordion.Root>
		</section>
	);
}

/* One step: a row that opens to say what the step is for, with its action
   and its icon over a wash of its tone. Amber is a step the panel needs,
   violet one that can wait, green one that is done. */
function StepRow({ step, facts }: { step: SetupStep; facts: Facts }) {
	const copy = stepCopy[step.id];
	const tone: Tone = step.done
		? "success"
		: step.optional
			? "violet"
			: "warning";
	return (
		<Accordion.Item
			value={step.id}
			className={cn(
				"group/step overflow-hidden rounded-xl bg-background transition-colors data-open:bg-card",
				toneClass(tone),
			)}
		>
			<div className="group-data-open/step:tone-wash">
				<Accordion.Header>
					<Accordion.Trigger className="group/trigger flex min-h-12 w-full items-center gap-3 rounded-xl py-2.5 pr-2.5 pl-4 text-left text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2">
						{step.done ? (
							<span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-success-foreground">
								<CheckIcon className="size-3" strokeWidth={3} />
							</span>
						) : (
							<span className="size-5 shrink-0 rounded-full border-2 border-border-strong group-aria-expanded/trigger:border-(--tone)" />
						)}
						{/* On a phone the tag sits under the title, so the title keeps
						    its one line. */}
						<span className="flex min-w-0 flex-1 items-center gap-3 max-sm:flex-col max-sm:items-start max-sm:gap-0.5">
							<span
								className={cn(
									"min-w-0 flex-1 text-pretty",
									step.done
										? "text-muted-foreground"
										: "font-medium group-aria-expanded/trigger:font-semibold",
								)}
							>
								{step.title}
							</span>
							<span className="shrink-0 text-muted-foreground text-xs">
								{step.done ? "Done" : step.optional ? "Optional" : "Required"}
							</span>
						</span>
						<span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-input bg-card text-foreground shadow-xs transition-colors group-hover/trigger:bg-accent">
							<ChevronDownIcon className="size-3.5 transition-transform duration-(--dur-popover) ease-(--ease-out) group-aria-expanded/trigger:rotate-180" />
						</span>
					</Accordion.Trigger>
				</Accordion.Header>
				<Accordion.Panel className="h-(--accordion-panel-height) overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none">
					<div className="flex items-end gap-6 pr-2.5 pb-4 pl-12">
						<div className="flex min-w-0 flex-1 flex-col items-start gap-3">
							<p className="max-w-[64ch] text-pretty text-muted-foreground text-sm">
								{copy.detail(facts)}
							</p>
							<Button
								variant={step.done ? "outline" : "default"}
								nativeButton={false}
								render={
									<Link href={step.href}>
										{step.done ? "Manage" : copy.action(facts)}
										<ArrowRightIcon data-icon="inline-end" />
									</Link>
								}
							/>
						</div>
						<IconTile
							icon={copy.icon}
							tone={tone}
							size="lg"
							// Its edges line up with the chevron button above it.
							className="-mb-1.5 max-sm:hidden"
						/>
					</div>
				</Accordion.Panel>
			</div>
		</Accordion.Item>
	);
}
