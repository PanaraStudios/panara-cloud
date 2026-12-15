"use client";

/* The form pattern (docs/design.md, "Forms"): groups of fields without
   boxes, one way to label and explain a field, an "Advanced" part that opens
   by itself when it holds something, and the save bar that owns submit,
   dirty state, shortcuts and the warning before leaving. */

import * as React from "react";
import type {
	Control,
	ControllerFieldState,
	ControllerRenderProps,
	FieldPath,
	FieldValues,
	UseFormReturn,
} from "react-hook-form";
import { useWatch } from "react-hook-form";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { type Choice, ChoicePicker } from "@/components/ui/choice-picker";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	useFormField,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
	DisclosureIcon,
	FieldErrorIcon,
	TestPassedIcon,
} from "@/components/ui-kit/form-icons";
import { BackLink } from "@/components/ui-kit/primitives";
import { errorMessage } from "@/lib/auth/errors";
import { useShortcut, useShortcutModifier } from "@/lib/dashboard/use-shortcut";
import { useRouter } from "@/lib/router";
import { cn } from "@/lib/utils";

/** The top of a form page in Settings: one back link to the list, the
    title ("New …", "Edit …") and at most one line under it. */
export function FormPageHeader({
	backHref,
	backLabel,
	title,
	description,
}: {
	backHref: string;
	backLabel: string;
	title: React.ReactNode;
	description?: React.ReactNode;
}) {
	return (
		<div className="space-y-1">
			<BackLink
				href={backHref}
				label={backLabel}
				onEscape={false}
				className="mb-3"
			/>
			<h1 className="text-h3">{title}</h1>
			{description ? (
				<p className="text-muted-foreground text-sm">{description}</p>
			) : null}
		</div>
	);
}

/** The body of a form page: its groups stack, and from about 900px of width
    each group's title moves into a column on the left. */
export function FormBody({
	className,
	children,
}: {
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<div className={cn("@container/form flex min-w-0 flex-col", className)}>
			{children}
		</div>
	);
}

const GROUP =
	"grid min-w-0 gap-x-10 gap-y-4 border-border border-t py-6 first:border-t-0 first:pt-2 @4xl/form:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]";

function GroupTitle({
	title,
	description,
}: {
	title: React.ReactNode;
	description?: React.ReactNode;
}) {
	return (
		<>
			<h3 className="font-semibold text-sm">{title}</h3>
			{description ? (
				<p className="mt-1 text-[13px] text-muted-foreground leading-snug">
					{description}
				</p>
			) : null}
		</>
	);
}

/** Fields that belong together, under one name and one line. No box: a
    hairline above it splits it from the group before. */
export function FormGroup({
	title,
	description,
	className,
	children,
}: {
	title: React.ReactNode;
	description?: React.ReactNode;
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<section className={cn(GROUP, className)}>
			<div className="min-w-0">
				<GroupTitle title={title} description={description} />
			</div>
			<div className="flex min-w-0 flex-col gap-5">{children}</div>
		</section>
	);
}

/** A group that is closed until wanted: its title is the toggle, and the
    line under it lists what is inside so nobody opens it to find out. */
export function FormDisclosure({
	title,
	summary,
	open,
	onOpenChange,
	closed,
	children,
}: {
	title: React.ReactNode;
	summary: React.ReactNode;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** One quiet line in the fields' place while it is closed ("Not set:
	    …"), for a page of disclosures where the summary describes. */
	closed?: React.ReactNode;
	children: React.ReactNode;
}) {
	return (
		// The section is the collapsible's own element, so it is a sibling of
		// the groups and takes the hairline between them.
		<Collapsible
			open={open}
			onOpenChange={onOpenChange}
			render={<section className={GROUP} />}
		>
			<div className="min-w-0">
				<h3 className="font-semibold text-sm">
					<CollapsibleTrigger className="group/disclosure -mx-1 inline-flex items-center gap-1 rounded-sm px-1 text-left outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
						{title}
						<DisclosureIcon
							aria-hidden
							className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/disclosure:rotate-90"
						/>
					</CollapsibleTrigger>
				</h3>
				<p className="mt-1 text-[13px] text-muted-foreground leading-snug">
					{summary}
				</p>
			</div>
			<CollapsibleContent className="flex min-w-0 flex-col gap-5">
				{children}
			</CollapsibleContent>
			{closed && !open ? (
				<p className="min-w-0 text-[13px] text-muted-foreground leading-snug">
					{closed}
				</p>
			) : null}
		</Collapsible>
	);
}

/** Fields side by side: two columns where there is room, one on a phone.
    `wide` on a field makes it take the whole row. */
export function FieldRow({
	className,
	children,
}: {
	className?: string;
	children: React.ReactNode;
}) {
	return (
		<div className="@container/row min-w-0">
			<div
				className={cn(
					"grid items-start gap-x-4 gap-y-5 @lg/row:grid-cols-2",
					className,
				)}
			>
				{children}
			</div>
		</div>
	);
}

function OptionalMark() {
	return <span className="font-normal text-muted-foreground">Optional</span>;
}

/** The line under a field: its error while there is one, else its hint. */
export function FieldNote({ hint }: { hint?: React.ReactNode }) {
	const { error, formMessageId } = useFormField();
	if (error) {
		return (
			<p
				id={formMessageId}
				className="flex items-start gap-1.5 text-[13px] text-destructive leading-snug"
			>
				<FieldErrorIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
				<span>{String(error.message)}</span>
			</p>
		);
	}
	if (!hint) return null;
	return (
		<FormDescription className="text-[13px] leading-snug">
			{hint}
		</FormDescription>
	);
}

type RenderField<T extends FieldValues, N extends FieldPath<T>> = (
	field: ControllerRenderProps<T, N>,
	state: ControllerFieldState,
) => React.ReactElement;

type FieldProps<T extends FieldValues, N extends FieldPath<T>> = {
	control: Control<T>;
	name: N;
	label: React.ReactNode;
	/** Marks the field "Optional"; required fields carry no mark. */
	optional?: boolean;
	/** One line under the field; an error takes its place. */
	hint?: React.ReactNode;
	/** Takes the whole row of a `FieldRow`. */
	wide?: boolean;
	className?: string;
};

/** One field: label, control, then its hint or error. `children` renders
    the control (it receives the id and ARIA wiring); `addon` sits beside
    it (a generate button, a menu). */
export function FieldBlock<T extends FieldValues, N extends FieldPath<T>>({
	control,
	name,
	label,
	optional,
	hint,
	wide,
	className,
	addon,
	wrapControl = true,
	children,
}: FieldProps<T, N> & {
	addon?: React.ReactNode | RenderField<T, N>;
	/** False when the control puts `FormControl` on its own part (a select's trigger). */
	wrapControl?: boolean;
	children: RenderField<T, N>;
}) {
	const renderControl = (
		field: ControllerRenderProps<T, N>,
		state: ControllerFieldState,
	) =>
		wrapControl ? (
			<FormControl>{children(field, state)}</FormControl>
		) : (
			children(field, state)
		);
	return (
		<FormField
			control={control}
			name={name}
			render={({ field, fieldState }) => (
				<FormItem
					className={cn(
						"flex min-w-0 flex-col gap-2 space-y-0",
						wide && "col-span-full",
						className,
					)}
				>
					<FormLabel className="gap-1.5">
						{label}
						{optional ? <OptionalMark /> : null}
					</FormLabel>
					{addon ? (
						<div className="flex min-w-0 items-start gap-2">
							<div className="min-w-0 flex-1">
								{renderControl(field, fieldState)}
							</div>
							{typeof addon === "function" ? addon(field, fieldState) : addon}
						</div>
					) : (
						renderControl(field, fieldState)
					)}
					<FieldNote hint={hint} />
				</FormItem>
			)}
		/>
	);
}

/** A text field. Values are strings; a number is parsed when the form is
    sent, so an empty box stays empty instead of becoming 0. */
export function TextField<T extends FieldValues, N extends FieldPath<T>>({
	placeholder,
	type = "text",
	inputMode,
	mono,
	autoFocus,
	autoComplete,
	disabled,
	addon,
	...props
}: FieldProps<T, N> & {
	placeholder?: string;
	type?: "text" | "password";
	inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
	/** For values people copy or compare: paths, cron, names in config. */
	mono?: boolean;
	autoFocus?: boolean;
	autoComplete?: string;
	disabled?: boolean;
	addon?: React.ReactNode | RenderField<T, N>;
}) {
	return (
		<FieldBlock {...props} addon={addon}>
			{(field) => (
				<Input
					{...field}
					value={field.value ?? ""}
					type={type}
					inputMode={inputMode}
					placeholder={placeholder}
					autoFocus={autoFocus}
					autoComplete={
						autoComplete ?? (type === "password" ? "new-password" : "off")
					}
					credential={type === "password"}
					disabled={disabled}
					spellCheck={false}
					className={cn(mono && "font-mono text-[13px] md:text-[13px]")}
				/>
			)}
		</FieldBlock>
	);
}

/** A choice from a list (more than five options, or names people made):
    a full-width `Select`. An empty value shows the placeholder. An option
    with its own `icon` (a brand's logo) shows it in the list and in the
    field; the others get the mark of their label. */
export function SelectField<T extends FieldValues, N extends FieldPath<T>>({
	options,
	placeholder,
	names,
	disabled,
	onChange,
	...props
}: FieldProps<T, N> & {
	options: readonly {
		value: string;
		label: string;
		icon?: React.ReactNode;
	}[];
	placeholder?: string;
	/** What the options name when they are names (servers, organizations). */
	names?: React.ComponentProps<typeof Select>["names"];
	disabled?: boolean;
	/** After the value changes (clearing a field that no longer applies). */
	onChange?: (value: string) => void;
}) {
	return (
		<FieldBlock {...props} wrapControl={false}>
			{(field, state) => (
				<Select
					names={names}
					value={field.value || null}
					onValueChange={(value) => {
						field.onChange(value ?? "");
						onChange?.(value ?? "");
					}}
					disabled={disabled}
				>
					<FormControl>
						<SelectTrigger
							ref={field.ref}
							onBlur={field.onBlur}
							aria-invalid={!!state.error}
							className="w-full"
						>
							<SelectValue placeholder={placeholder} />
						</SelectTrigger>
					</FormControl>
					<SelectContent>
						{options.map((option) =>
							option.icon ? (
								<SelectItem
									key={option.value}
									value={option.value}
									autoIcon={false}
								>
									{option.icon}
									{option.label}
								</SelectItem>
							) : (
								<SelectItem key={option.value} value={option.value}>
									{option.label}
								</SelectItem>
							),
						)}
					</SelectContent>
				</Select>
			)}
		</FieldBlock>
	);
}

/** An on/off setting inside a form: the switch first, then what it does,
    so it lines up with the fields above it. */
export function SwitchField<T extends FieldValues, N extends FieldPath<T>>({
	control,
	name,
	label,
	hint,
	wide = true,
	onChange,
	className,
}: Omit<FieldProps<T, N>, "optional"> & {
	/** After the value changes (clearing a field it turned off). */
	onChange?: (checked: boolean) => void;
}) {
	return (
		<FormField
			control={control}
			name={name}
			render={({ field }) => (
				<FormItem
					className={cn(
						"flex min-w-0 items-start gap-3 space-y-0",
						wide && "col-span-full",
						className,
					)}
				>
					<FormControl>
						<Switch
							ref={field.ref}
							name={field.name}
							checked={!!field.value}
							onBlur={field.onBlur}
							onCheckedChange={(checked) => {
								field.onChange(checked);
								onChange?.(checked);
							}}
							className="mt-0.5"
						/>
					</FormControl>
					<div className="flex min-w-0 flex-col gap-1">
						<FormLabel className="leading-snug">{label}</FormLabel>
						<FieldNote hint={hint} />
					</div>
				</FormItem>
			)}
		/>
	);
}

/** A choice of a few kinds, all in view (`ChoicePicker`). The hint can
    depend on what is chosen. */
export function ChoiceField<
	T extends FieldValues,
	N extends FieldPath<T>,
	Value extends string,
>({
	options,
	onChange,
	hint,
	...props
}: Omit<FieldProps<T, N>, "hint"> & {
	options: readonly Choice<Value>[];
	hint?: React.ReactNode | ((value: Value | "") => React.ReactNode);
	onChange?: (value: Value) => void;
}) {
	const value = useWatch({ control: props.control, name: props.name }) as
		| Value
		| ""
		| undefined;
	return (
		<FieldBlock
			{...props}
			hint={typeof hint === "function" ? hint(value ?? "") : hint}
		>
			{(field, state) => (
				<ChoicePicker
					ref={field.ref}
					value={field.value ?? ""}
					invalid={!!state.error}
					options={options}
					onValueChange={(next) => {
						field.onChange(next);
						onChange?.(next);
					}}
				/>
			)}
		</FieldBlock>
	);
}

/** "Test connection" for a form that reaches another system, placed after
    the fields it uses. It tests the values as typed: `run` resolves to what
    was reached ("Connected to bucket backups"), throws with the reason, or
    returns null when it didn't run (a field it needs is empty; the field
    shows why). While it runs the button spins; the result is one line next
    to it, and any change to `values` clears it. */
export function TestConnection({
	run,
	values,
	label = "Test connection",
	disabledReason,
	afterFailure,
}: {
	run: () => Promise<string | null>;
	/** The fields the test uses; a change clears the result. */
	values: unknown;
	label?: string;
	/** Why the test can't run now; written beside the button, not only in
	    its tooltip, so it is read on a touch screen too. */
	disabledReason?: string;
	/** What to offer beside a failed result (authorize again, say). */
	afterFailure?: React.ReactNode;
}) {
	const [testing, setTesting] = React.useState(false);
	const [result, setResult] = React.useState<{
		ok: boolean;
		message: string;
	} | null>(null);
	const key = JSON.stringify(values ?? null);
	// Any change of the tested values clears the result.
	React.useEffect(() => {
		setResult(null);
	}, [key]);
	const start = async () => {
		setTesting(true);
		setResult(null);
		try {
			const reached = await run();
			if (reached !== null) setResult({ ok: true, message: reached });
		} catch (caught) {
			setResult({ ok: false, message: errorMessage(caught) });
		} finally {
			setTesting(false);
		}
	};
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
			<Button
				type="button"
				variant="outline"
				isLoading={testing}
				disabledReason={disabledReason}
				onClick={() => void start()}
			>
				{label}
			</Button>
			<p
				aria-live="polite"
				className={cn(
					"flex min-w-0 items-start gap-1.5 text-[13px] leading-snug",
					result
						? result.ok
							? "text-success"
							: "text-destructive"
						: "text-muted-foreground",
				)}
			>
				{result ? (
					<>
						{result.ok ? (
							<TestPassedIcon
								aria-hidden
								className="mt-0.5 size-3.5 shrink-0"
							/>
						) : (
							<FieldErrorIcon
								aria-hidden
								className="mt-0.5 size-3.5 shrink-0"
							/>
						)}
						<span className="min-w-0 break-words">{result.message}</span>
					</>
				) : (
					disabledReason
				)}
			</p>
			{result && !result.ok ? afterFailure : null}
		</div>
	);
}

/** Whether a new form may focus its first field: only with a mouse or a
    trackpad, so a phone doesn't open its keyboard over the page. */
export function useFirstFieldFocus(creating: boolean) {
	return React.useMemo(
		() =>
			creating &&
			typeof window !== "undefined" &&
			window.matchMedia("(pointer: fine)").matches,
		[creating],
	);
}

/** Where a form waits for the record it edits: the shape of its groups. */
export function FormSkeleton({ groups = 2 }: { groups?: number }) {
	return (
		<FormBody>
			<div role="status" aria-label="Loading" className="contents">
				{Array.from({ length: groups }, (_, group) => (
					<div key={group} className={GROUP}>
						<div className="flex flex-col gap-2">
							<Skeleton className="h-4 w-28" />
							<Skeleton className="h-3.5 w-44" />
						</div>
						<div className="grid gap-5 @lg/form:grid-cols-2">
							{[0, 1, 2].map((field) => (
								<div key={field} className="flex flex-col gap-2">
									<Skeleton className="h-3.5 w-24" />
									<Skeleton className="h-9 w-full rounded-lg" />
								</div>
							))}
						</div>
					</div>
				))}
			</div>
		</FormBody>
	);
}

/** Saving a form: the busy flag, the error the save bar shows, and the
    toasts. `save` throws to fail; `onSaved` runs after the success toast. */
export function useFormSave<Values>({
	save,
	success,
	failure,
	onSaved,
}: {
	save: (values: Values) => Promise<void>;
	success:
		| string
		| ((values: Values) => { title: string; description?: string });
	failure: string;
	onSaved?: () => void;
}) {
	const [saving, setSaving] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const submit = async (values: Values) => {
		setSaving(true);
		setError(null);
		try {
			await save(values);
			const done =
				typeof success === "string" ? { title: success } : success(values);
			toast.success(
				done.title,
				done.description ? { description: done.description } : undefined,
			);
			onSaved?.();
		} catch (caught) {
			const message = errorMessage(caught);
			setError(message);
			toast.error(failure, { description: message });
		} finally {
			setSaving(false);
		}
	};
	return { saving, error, submit };
}

/** While `active`, leaving the page asks first: closing the tab, and any
    link inside the app. Browser Back is not caught. */
function useLeaveGuard(active: boolean) {
	const [pending, setPending] = React.useState<string | null>(null);
	React.useEffect(() => {
		if (!active) return;
		const onBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		// Capture on window runs before the router's own link handler.
		const onClick = (event: MouseEvent) => {
			if (
				event.defaultPrevented ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey
			)
				return;
			const anchor = (event.target as Element | null)?.closest?.("a[href]");
			if (!(anchor instanceof HTMLAnchorElement)) return;
			if (anchor.target && anchor.target !== "_self") return;
			if (anchor.hasAttribute("download")) return;
			const url = new URL(anchor.href, window.location.href);
			if (url.origin !== window.location.origin) return;
			if (
				url.pathname === window.location.pathname &&
				url.search === window.location.search
			)
				return;
			event.preventDefault();
			event.stopPropagation();
			setPending(`${url.pathname}${url.search}${url.hash}`);
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		window.addEventListener("click", onClick, true);
		return () => {
			window.removeEventListener("beforeunload", onBeforeUnload);
			window.removeEventListener("click", onClick, true);
		};
	}, [active]);
	return { pending, setPending };
}

/** Why a save failed, for a form without a save bar (a dialog, a settings
    section): the alert mark, what failed, then the server's message. */
export function FormSaveError({
	error,
	label = "Couldn't save.",
}: {
	error: string | null;
	label?: string;
}) {
	if (!error) return null;
	return (
		<p
			role="alert"
			className="flex min-w-0 items-start gap-1.5 text-destructive text-sm"
		>
			<FieldErrorIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
			<span className="min-w-0">
				{label}{" "}
				<span className="break-words text-muted-foreground">{error}</span>
			</span>
		</p>
	);
}

/** The end of a form that is one section of a settings page, not a page of
    its own: why the last save failed on the left, the section's buttons on
    the right. */
export function SectionActions({
	error = null,
	failureLabel,
	children,
}: {
	error?: string | null;
	failureLabel?: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
			<div className="flex min-w-0 flex-1 basis-48" aria-live="polite">
				<FormSaveError error={error} label={failureLabel} />
			</div>
			<div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
				{children}
			</div>
		</div>
	);
}

/** The save bar at the foot of a form page, pinned to the bottom of the
    window: where the form stands on the left (unsaved, what to fix, why a
    save failed), Cancel and the submit on the right. Editing, the submit
    waits for a change; creating, it is always on, so pressing it shows what
    is missing. ⌘S and ⌘↵ submit from anywhere on the page. */
export function FormBar<T extends FieldValues>({
	form,
	formId,
	creating,
	submitLabel,
	cancelHref,
	saving,
	error,
	savingLabel,
	failureLabel,
}: {
	form: UseFormReturn<T>;
	formId: string;
	creating: boolean;
	/** The verb and the thing: "Add domain", "Create schedule"; "Save" when editing. */
	submitLabel: string;
	/** The button's label while it runs, where "Creating…" or "Saving…" would
	    be wrong ("Starting restore…"). */
	savingLabel?: string;
	/** What the bar says when the server refuses, where "Couldn't create
	    it." would be wrong ("Couldn't start the restore."). */
	failureLabel?: string;
	cancelHref: string;
	saving: boolean;
	error: string | null;
}) {
	const router = useRouter();
	const modifier = useShortcutModifier();
	const { isDirty, errors, submitCount } = form.formState;
	const guard = useLeaveGuard(isDirty && !saving);
	const errorCount = Object.keys(errors).length;
	const submit = React.useCallback(() => {
		const element = document.getElementById(formId);
		if (!(element instanceof HTMLFormElement) || saving) return;
		if (!creating && !form.formState.isDirty) return;
		element.requestSubmit();
	}, [formId, saving, creating, form]);
	// Ahead of the shell's ⌘S, which only knows buttons by their label.
	useShortcut("mod+s", submit, { anywhere: true, priority: 5 });
	useShortcut("mod+Enter", submit, { anywhere: true, priority: 5 });

	const status = error ? (
		<p
			role="alert"
			className="flex min-w-0 items-start gap-1.5 text-destructive text-sm"
		>
			<FieldErrorIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
			<span className="min-w-0">
				{failureLabel ?? (creating ? "Couldn't create it." : "Couldn't save.")}{" "}
				<span className="break-words text-muted-foreground">{error}</span>
			</span>
		</p>
	) : submitCount > 0 && errorCount > 0 ? (
		<button
			type="button"
			onClick={() => {
				const first = Object.keys(errors)[0];
				if (first) form.setFocus(first as FieldPath<T>);
			}}
			className="flex items-center gap-1.5 rounded-sm text-destructive text-sm outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
		>
			<FieldErrorIcon aria-hidden className="size-4 shrink-0" />
			{errorCount === 1
				? "1 field needs attention"
				: `${errorCount} fields need attention`}
		</button>
	) : isDirty && !creating ? (
		<p className="flex items-center gap-2 text-muted-foreground text-sm">
			<span aria-hidden className="size-1.5 rounded-full bg-warning" />
			Unsaved changes
		</p>
	) : null;

	return (
		<>
			<div className="sticky bottom-(--frame-gap) z-10 -mx-1 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-border border-t bg-background px-1 py-3">
				<div
					className="flex min-w-0 flex-1 basis-48 items-center"
					aria-live="polite"
				>
					{status}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<Button
						type="button"
						variant="ghost"
						onClick={() =>
							isDirty ? guard.setPending(cancelHref) : router.push(cancelHref)
						}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						form={formId}
						aria-keyshortcuts={
							modifier === "⌘" ? "Meta+S Meta+Enter" : "Control+S Control+Enter"
						}
						isLoading={saving}
						disabledReason={!creating && !isDirty ? "No changes" : undefined}
					>
						{saving
							? (savingLabel ?? (creating ? "Creating…" : "Saving…"))
							: submitLabel}
					</Button>
				</div>
			</div>
			<AlertDialog
				open={guard.pending !== null}
				onOpenChange={(open) => {
					if (!open) guard.setPending(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Leave without saving?</AlertDialogTitle>
						<AlertDialogDescription>
							The changes on this page haven't been saved and will be lost.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								const href = guard.pending;
								guard.setPending(null);
								if (href) router.push(href);
							}}
						>
							Discard changes
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

export type { Choice };
