"use client";

import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "cn";
import copy from "copy-to-clipboard";
import * as React from "react";
import { toast } from "sonner";
import { CopyIcon, HideIcon, RefreshIcon, ShowIcon } from "@/components/glyphs";
import { Button } from "@/components/ui/button";
import {
	InputValidation,
	type InputValidationProps,
} from "@/components/ui/inline-toast";
import { credentialInputProps } from "@/lib/credential-input";
import { generateRandomPassword } from "@/lib/password-utils";

/* Input: field fill, 1px border, 10px radius, 36px tall, 14px text.
   Focus swaps the border to the ring colour (violet, lilac in dark) and adds
   a soft 2px ring.
   Panara Cloud keeps the extras its screens rely on: the reveal / generate
   buttons on password fields, a copy button and an inline error message. */
const inputClassName =
	"h-control w-full min-w-0 rounded-lg border border-input bg-field px-2.5 py-1 text-base text-foreground shadow-none transition-[border-color,box-shadow] outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-faint-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60 disabled:shadow-none aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-sm";

export interface InputProps
	extends React.ComponentProps<"input">,
		InputValidationProps {
	credential?: boolean;
	errorMessage?: string;
	enablePasswordGenerator?: boolean;
	passwordGeneratorLength?: number;
	enableCopyButton?: boolean;
}

function Input({
	className,
	type,
	credential = false,
	validationMessage,
	validationMessages,
	onValidationClear,
	errorMessage,
	enablePasswordGenerator = false,
	passwordGeneratorLength,
	enableCopyButton = false,
	ref,
	...props
}: InputProps) {
	const [showPassword, setShowPassword] = React.useState(false);
	const inputRef = React.useRef<HTMLInputElement | null>(null);
	// Inside an InputGroup the group's addons own the reveal/copy controls.
	const inGroup =
		(props as { "data-slot"?: string })["data-slot"] === "input-group-control";
	const isPassword = type === "password" && !inGroup;
	const shouldShowGenerator =
		isPassword && enablePasswordGenerator && !props.disabled && !props.readOnly;
	const showCopy = enableCopyButton && !inGroup;
	const trailingButtons =
		(shouldShowGenerator ? 1 : 0) + (isPassword ? 1 : 0) + (showCopy ? 1 : 0);
	const inputType = isPassword ? (showPassword ? "text" : "password") : type;
	// Base UI decides on the first render whether the input is controlled. A
	// form field whose value arrives later (an edit form waiting for its
	// record) would stay empty, so an undefined value is held as "".
	const pendingValue =
		"value" in props &&
		props.value === undefined &&
		props.defaultValue === undefined &&
		props.onChange !== undefined;

	const setRefs = React.useCallback(
		(node: HTMLInputElement | null) => {
			inputRef.current = node;
			if (typeof ref === "function") {
				ref(node);
			} else if (ref && typeof ref === "object") {
				(ref as { current: HTMLInputElement | null }).current = node;
			}
		},
		[ref],
	);

	const handleGeneratePassword = () => {
		const nextValue =
			typeof passwordGeneratorLength === "number" && passwordGeneratorLength > 0
				? generateRandomPassword(Math.floor(passwordGeneratorLength))
				: generateRandomPassword();
		const input = inputRef.current;
		if (!input) return;
		const valueSetter = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		if (valueSetter) {
			valueSetter.call(input, nextValue);
		} else {
			input.value = nextValue;
		}
		input.dispatchEvent(new Event("input", { bubbles: true }));
	};

	const handleCopy = () => {
		copy(inputRef.current?.value || "");
		toast.success("Copied");
	};

	const control = (
		<InputValidation
			validationMessage={validationMessage}
			validationMessages={validationMessages}
			onValidationClear={onValidationClear}
		>
			<InputPrimitive
				type={inputType}
				data-slot="input"
				className={cn(
					inputClassName,
					trailingButtons === 1 && "pr-9",
					trailingButtons === 2 && "pr-16",
					trailingButtons === 3 && "pr-[5.75rem]",
					className,
				)}
				ref={setRefs}
				{...props}
				{...(pendingValue ? { value: "" } : {})}
				name={
					props.name ??
					(credential && type === "password" ? "service-secret" : undefined)
				}
				{...(credential ? credentialInputProps(type === "password") : {})}
			/>
		</InputValidation>
	);

	const trailingButtonClass = "text-muted-foreground hover:text-foreground";

	const inputElement =
		trailingButtons > 0 ? (
			<div className="relative w-full min-w-0">
				{control}
				<div className="absolute inset-y-0 right-1.5 flex items-center gap-1">
					{shouldShowGenerator && (
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={trailingButtonClass}
							onClick={handleGeneratePassword}
							aria-label="Generate password"
							title="Generate password"
							tabIndex={-1}
						>
							<RefreshIcon className="size-3.5" />
						</Button>
					)}
					{isPassword && (
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={trailingButtonClass}
							onClick={() => setShowPassword(!showPassword)}
							aria-label={showPassword ? "Hide value" : "Show value"}
							tabIndex={-1}
						>
							{showPassword ? (
								<HideIcon className="size-3.5" />
							) : (
								<ShowIcon className="size-3.5" />
							)}
						</Button>
					)}
					{showCopy && (
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							className={trailingButtonClass}
							onClick={handleCopy}
							aria-label="Copy value"
						>
							<CopyIcon className="size-3.5" />
						</Button>
					)}
				</div>
			</div>
		) : (
			control
		);

	return (
		<>
			{inputElement}
			{errorMessage && (
				<span className="text-sm text-destructive">{errorMessage}</span>
			)}
		</>
	);
}

/** Integer field: hands react-hook-form a number instead of the input's string. */
function NumberInput({ className, ref, ...props }: InputProps) {
	return (
		<Input
			type="text"
			className={cn("text-left", className)}
			ref={ref}
			{...props}
			value={props.value == null ? undefined : String(props.value)}
			onChange={(e) => {
				const value = e.target.value;
				if (value === "") {
					props.onChange?.(e);
				} else {
					const number = Number.parseInt(value, 10);
					if (!Number.isNaN(number)) {
						const syntheticEvent = {
							...e,
							target: {
								...e.target,
								value: number,
							},
						};
						props.onChange?.(
							syntheticEvent as unknown as React.ChangeEvent<HTMLInputElement>,
						);
					}
				}
			}}
		/>
	);
}

export { Input, inputClassName, NumberInput };
