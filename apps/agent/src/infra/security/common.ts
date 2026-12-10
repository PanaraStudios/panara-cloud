import { toBase64 } from "../shell";

export const MANAGED_HEADER = "# Managed by Panara Cloud";

const IPV4_OCTET = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${IPV4_OCTET}(\\.${IPV4_OCTET}){3}$`);
const IPV6_LIKE = /^[0-9a-fA-F:]+:[0-9a-fA-F:]*$/;
export const isIp = (value: string) =>
	IPV4.test(value) || IPV6_LIKE.test(value);

export const refuseUnless = (ok: boolean, message: string) => {
	if (!ok) throw new Error(message);
};

export const isTrue = (values: Record<string, string>, key: string) =>
	values[key] === "true";

export const installedAndActive = (values: Record<string, string>) => ({
	installed: isTrue(values, "installed"),
	active: isTrue(values, "active"),
});

// The ufw summary both the ports view and the audit show.
export const ufwState = <Missing>(
	values: Record<string, string>,
	missing: Missing,
) => ({
	...installedAndActive(values),
	defaultIncoming: values.defaultIncoming || missing,
});

export const words = (row: string) => row.trim().split(/\s+/);

export const toInt = (value: string | undefined) =>
	Number.parseInt(value ?? "0", 10) || 0;

// Splits `a|b|c` rows; the last column keeps any further separators.
export const columns = (line: string, count: number, separator = "|") => {
	const parts = line.split(separator);
	return [...parts.slice(0, count - 1), parts.slice(count - 1).join(separator)];
};

// Writes `content` to a root-owned file without putting it on a command line.
export const writeFileStep = (content: string, path: string, filter?: string) =>
	[
		`echo '${toBase64(content)}'`,
		"base64 -d",
		filter,
		`$SUDO tee ${path} >/dev/null`,
	]
		.filter(Boolean)
		.join(" | ");
