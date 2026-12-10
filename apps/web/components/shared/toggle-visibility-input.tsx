"use client";

import { Input, type InputProps } from "../ui/input";

/** A secret shown as dots, with reveal and copy buttons inside the field. */
export const ToggleVisibilityInput = (props: InputProps) => (
	<Input {...props} type="password" enableCopyButton />
);
