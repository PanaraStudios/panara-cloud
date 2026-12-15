// Shell scripts written as nested arrays: a string is a line, a nested array
// is a block one tab deeper, and false/null/undefined entries are left out,
// so optional steps read as `condition && "line"`.
export type Block = readonly Line[];
type Line = string | false | null | undefined | Block;

const render = (block: Block, indent: string, out: string[] = []): string[] => {
	for (const line of block) {
		if (line === false || line == null) continue;
		if (typeof line !== "string") {
			for (const part of render(line, indent)) out.push(part && indent + part);
			continue;
		}
		out.push(...line.split("\n"));
	}
	return out;
};

// `indent` is what one level of nesting adds.
export const lines = (block: Block, indent = "\t"): string =>
	render(block, indent).join("\n");

// The framing every agent script has had: one empty line before and after.
export const script = (block: Block): string => `\n${lines(block)}\n`;

export const ifThen = (
	condition: string,
	then: Block,
	otherwise?: Block,
): Block => [
	`if ${condition}; then`,
	then,
	...(otherwise ? ["else", otherwise] : []),
	"fi",
];

// if / elif / ... / else from a list of [condition, block] pairs.
export const firstOf = (
	branches: readonly (readonly [string, Block])[],
	otherwise?: Block,
): Block => [
	...branches.flatMap(([condition, then], index) => [
		`${index === 0 ? "if" : "elif"} ${condition}; then`,
		then,
	]),
	...(otherwise ? ["else", otherwise] : []),
	"fi",
];

export const forEach = (name: string, list: string, body: Block): Block => [
	`for ${name} in ${list}; do`,
	body,
	"done",
];

export type CaseArm = readonly [patterns: readonly string[], body: Block];

// `case` with each arm's body indented under its patterns and closed by `;;`.
export const caseOf = (subject: string, arms: readonly CaseArm[]): Block => [
	`case "${subject}" in`,
	...arms.flatMap(([patterns, body]) => [
		`${patterns.join(" | ")})`,
		[...body, ";;"],
	]),
	"esac",
];

export const hasCommand = (name: string) =>
	`command -v ${name} >/dev/null 2>&1`;

export const fail = (message: string): Block => [
	`echo "${message}" >&2`,
	"exit 1",
];

// Starts a list that splitSections hands back under `name`.
export const section = (name: string) => `echo "<<${name}"`;

// Prints `name=true` or `name=false` for keyValues to read.
export const reportFlag = (name: string, test: string) =>
	`${test} && echo "${name}=true" || echo "${name}=false"`;

export const FIND_SSHD = "SSHD=$(command -v sshd || echo /usr/sbin/sshd)";

export const OS_ID = `OS_TYPE=$(grep -w "ID" /etc/os-release | cut -d "=" -f 2 | tr -d '"')`;
