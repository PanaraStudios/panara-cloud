"use client";

import { type CSSProperties, useState } from "react";
import type { Control, FieldPath, FieldValues } from "react-hook-form";
import { HideIcon, ShowIcon } from "@/components/glyphs";
import { CodeEditor } from "@/components/shared/code-editor";
import { VaultImportDialog } from "@/components/shared/vault-import-dialog";
import { Toggle } from "@/components/ui/toggle";
import { FieldBlock } from "@/components/ui-kit/form";

/** Lines of `KEY=value` in an editor, masked until shown, with values
    importable from a vault. While masked the editor is read only. */
export function EnvField<T extends FieldValues, N extends FieldPath<T>>({
	control,
	name,
	label,
	hint,
	placeholder,
	optional,
}: {
	control: Control<T>;
	name: N;
	label: string;
	hint?: React.ReactNode;
	placeholder: string;
	optional?: boolean;
}) {
	const [masked, setMasked] = useState(true);
	return (
		<FieldBlock
			control={control}
			name={name}
			label={label}
			hint={hint}
			optional={optional}
			addon={(field) => (
				<div className="flex shrink-0 items-center gap-2">
					<VaultImportDialog
						currentEnv={field.value ?? ""}
						onImport={(next) => field.onChange(next)}
					/>
					<Toggle
						variant="outline"
						size="sm"
						aria-label={masked ? `Show ${label}` : `Hide ${label}`}
						pressed={masked}
						onPressedChange={setMasked}
					>
						{masked ? <ShowIcon /> : <HideIcon />}
					</Toggle>
				</div>
			)}
		>
			{(field) => (
				<CodeEditor
					style={
						{ WebkitTextSecurity: masked ? "disc" : null } as CSSProperties
					}
					language="properties"
					disabled={masked}
					lineWrapping
					placeholder={placeholder}
					className="h-72 font-mono"
					value={field.value ?? ""}
					onChange={field.onChange}
					onBlur={field.onBlur}
				/>
			)}
		</FieldBlock>
	);
}
