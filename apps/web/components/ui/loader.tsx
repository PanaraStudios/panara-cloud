import { cn } from "@/lib/utils";

const SIZES = {
	/** Beside a line of text. */
	sm: "[--orb:12px]",
	/** Alone in the middle of a section. */
	md: "[--orb:22px]",
	/** Alone on a page or in a dialog. */
	lg: "[--orb:44px]",
} as const;

/** The panel's loading sign: one soft violet light that breathes. Pass a
    label when no text beside it says what is loading. Inside a button the
    spinner of `Button` is used instead: the light would vanish on violet. */
export function Loader({
	size = "sm",
	label,
	className,
}: {
	size?: keyof typeof SIZES;
	label?: string;
	className?: string;
}) {
	return (
		<span
			data-slot="loader"
			role={label ? "img" : undefined}
			aria-label={label}
			aria-hidden={label ? undefined : true}
			className={cn("loader-orb", SIZES[size], className)}
		/>
	);
}
