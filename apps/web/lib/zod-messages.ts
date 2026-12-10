import { z } from "zod";

/* Plain words for the checks a form schema states without a message of its
   own ("Too small: expected string to have >=1 characters" becomes
   "Required"). A message written in the schema always wins. */
export function plainMessage(issue: z.core.$ZodRawIssue): string | undefined {
	switch (issue.code) {
		case "too_small": {
			const min = Number(issue.minimum);
			if (issue.origin === "string")
				return min <= 1 ? "Required" : `At least ${min} characters`;
			if (issue.origin === "array" || issue.origin === "set")
				return min <= 1 ? "Choose at least one" : `Choose at least ${min}`;
			if (issue.origin === "number" || issue.origin === "int")
				return issue.inclusive === false
					? `Must be more than ${min}`
					: `Must be at least ${min}`;
			return undefined;
		}
		case "too_big": {
			const max = Number(issue.maximum);
			if (issue.origin === "string") return `At most ${max} characters`;
			if (issue.origin === "array" || issue.origin === "set")
				return `Choose at most ${max}`;
			if (issue.origin === "number" || issue.origin === "int")
				return issue.inclusive === false
					? `Must be less than ${max}`
					: `Must be at most ${max}`;
			return undefined;
		}
		case "invalid_format":
			if (issue.format === "email") return "Enter a valid email address";
			if (issue.format === "url")
				return "Enter a full URL, like https://example.com";
			return undefined;
		case "invalid_type":
			if (
				issue.input === undefined ||
				issue.input === null ||
				issue.input === ""
			)
				return "Required";
			if (issue.expected === "number" || issue.expected === "int")
				return "Enter a number";
			return undefined;
		default:
			return undefined;
	}
}

z.config({ customError: plainMessage });
