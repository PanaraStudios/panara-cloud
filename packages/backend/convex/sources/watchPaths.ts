// Watch-path matching with micromatch's default semantics (micromatch
// itself isn't available in the Convex runtime): `*`, `?`, `**`,
// character classes, `{a,b}` braces, `!` negation, and wildcards don't match
// dotfiles unless the pattern names the dot. Extglobs (`+(a|b)`) and numeric
// brace ranges are not supported and match literally.

const MAX_EXPANSIONS = 256;
const MAX_PATTERN_LENGTH = 1024;

const expandBraces = (pattern: string): string[] => {
	let depth = 0;
	let start = -1;
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i];
		if (char === "\\") {
			i++;
			continue;
		}
		if (char === "{") {
			if (depth === 0) start = i;
			depth++;
		} else if (char === "}" && depth > 0) {
			depth--;
			if (depth === 0) {
				const body = pattern.slice(start + 1, i);
				const options: string[] = [];
				let level = 0;
				let last = 0;
				for (let j = 0; j < body.length; j++) {
					if (body[j] === "\\") j++;
					else if (body[j] === "{") level++;
					else if (body[j] === "}") level--;
					else if (body[j] === "," && level === 0) {
						options.push(body.slice(last, j));
						last = j + 1;
					}
				}
				options.push(body.slice(last));
				if (options.length < 2) continue;
				const prefix = pattern.slice(0, start);
				const suffix = pattern.slice(i + 1);
				const result: string[] = [];
				for (const option of options) {
					for (const expanded of expandBraces(prefix + option + suffix)) {
						result.push(expanded);
						if (result.length >= MAX_EXPANSIONS) return result;
					}
				}
				return result;
			}
		}
	}
	return [pattern];
};

// A glob compiles to a small program run over the file name with every
// thread of the match kept at once, so a match costs program length times
// name length whatever the pattern. A regular expression built from the same
// glob backtracks: a few `*` in one segment, or several `**`, took time
// polynomial in the length of a name that almost matches.
type Step =
	| { op: "char"; char: string }
	// One character other than "/".
	| { op: "any" }
	| { op: "class"; ranges: [string, string][]; negated: boolean }
	// Wildcards at the start of a segment never match a leading dot.
	| { op: "notDot" }
	// Goes on with the next step and, as another thread, at `other`.
	| { op: "split"; other: number }
	| { op: "jump"; to: number }
	| { op: "match" };

const star = (program: Step[]) => {
	const at = program.length;
	program.push(
		{ op: "split", other: at + 3 },
		{ op: "any" },
		{ op: "jump", to: at },
	);
};

// A whole path segment that doesn't start with a dot.
const segmentName = (program: Step[]) => {
	program.push({ op: "notDot" }, { op: "any" });
	star(program);
};

const repeat = (program: Step[], body: () => void) => {
	const split = { op: "split" as const, other: 0 };
	const at = program.push(split) - 1;
	body();
	program.push({ op: "jump", to: at });
	split.other = program.length;
};

const classRanges = (body: string): [string, string][] => {
	const ranges: [string, string][] = [];
	for (let i = 0; i < body.length; i++) {
		const from = body[i] as string;
		if (body[i + 1] === "-" && i + 2 < body.length) {
			ranges.push([from, body[i + 2] as string]);
			i += 2;
		} else {
			ranges.push([from, from]);
		}
	}
	return ranges;
};

const compileSegment = (program: Step[], segment: string) => {
	if (segment === "*") {
		segmentName(program);
		return;
	}
	if (/^[*?[]/.test(segment)) program.push({ op: "notDot" });
	for (let i = 0; i < segment.length; i++) {
		const char = segment[i] as string;
		if (char === "\\" && i + 1 < segment.length) {
			program.push({ op: "char", char: segment[++i] as string });
		} else if (char === "*") {
			while (segment[i + 1] === "*") i++;
			star(program);
		} else if (char === "?") {
			program.push({ op: "any" });
		} else if (char === "[") {
			const end = segment.indexOf("]", i + 2);
			if (end === -1) {
				program.push({ op: "char", char });
				continue;
			}
			let body = segment.slice(i + 1, end);
			const negated = body.startsWith("!") || body.startsWith("^");
			if (negated) body = body.slice(1);
			program.push({
				op: "class",
				ranges: classRanges(negated ? `/${body}` : body),
				negated,
			});
			i = end;
		} else {
			program.push({ op: "char", char });
		}
	}
};

// `prefix` and `suffix` are the characters every match starts and ends
// with: most files of a push fail one of them without the program running.
type Glob = { program: Step[]; prefix: string; suffix: string };

const literal = (program: Step[], from: number, to: number) =>
	program
		.slice(from, to)
		.map((step) => (step.op === "char" ? step.char : ""))
		.join("");

const compileGlob = (pattern: string): Glob => {
	const segments = pattern.split("/");
	const program: Step[] = [];
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i] as string;
		const isLast = i === segments.length - 1;
		if (segment !== "**") {
			compileSegment(program, segment);
			if (!isLast) program.push({ op: "char", char: "/" });
		} else if (!isLast) {
			repeat(program, () => {
				segmentName(program);
				program.push({ op: "char", char: "/" });
			});
		} else if (i === 0) {
			const split = { op: "split" as const, other: 0 };
			program.push(split);
			segmentName(program);
			repeat(program, () => {
				program.push({ op: "char", char: "/" });
				segmentName(program);
			});
			split.other = program.length;
		} else {
			// "a/**" matches "a" and everything below it.
			if (segments[i - 1] !== "**") program.pop();
			repeat(program, () => {
				program.push({ op: "char", char: "/" });
				segmentName(program);
			});
		}
	}
	program.push({ op: "match" });
	const end = program.length - 1;
	let head = 0;
	while (program[head]?.op === "char") head++;
	let tail = end;
	while (tail > head && program[tail - 1]?.op === "char") tail--;
	return {
		program,
		prefix: literal(program, 0, head),
		suffix: literal(program, tail, end),
	};
};

// What one `shouldDeploy` may spend on compiling and matching, in program
// steps. A webhook names as many files, of any length, as its sender likes.
const MAX_MATCH_STEPS = 4_000_000;
type Budget = { left: number };
const TOO_LARGE = new Error("Watch paths: too much to match");

const spend = (budget: Budget, steps: number) => {
	budget.left -= steps;
	if (budget.left < 0) throw TOO_LARGE;
};

const takes = (step: Step, char: string): boolean => {
	if (step.op === "char") return step.char === char;
	if (step.op === "any") return char !== "/";
	if (step.op !== "class") return false;
	return (
		step.ranges.some(([from, to]) => from <= char && char <= to) !==
		step.negated
	);
};

const runGlob = (glob: Glob, file: string, budget: Budget): boolean => {
	spend(budget, 1);
	if (!file.startsWith(glob.prefix) || !file.endsWith(glob.suffix)) {
		return false;
	}
	const { program } = glob;
	let visited = program.length;
	const seenAt = new Int32Array(program.length).fill(-1);
	// Follows the steps that read nothing, down to the ones that wait for
	// the character at `at`.
	const add = (threads: number[], start: number, at: number) => {
		const pending = [start];
		while (pending.length > 0) {
			const pc = pending.pop() as number;
			if (seenAt[pc] === at) continue;
			seenAt[pc] = at;
			visited++;
			const step = program[pc] as Step;
			if (step.op === "jump") pending.push(step.to);
			else if (step.op === "split") pending.push(step.other, pc + 1);
			else if (step.op !== "notDot") threads.push(pc);
			else if (file[at] !== ".") pending.push(pc + 1);
		}
	};
	let threads: number[] = [];
	add(threads, 0, 0);
	for (let at = 0; at < file.length && threads.length > 0; at++) {
		spend(budget, visited);
		visited = 0;
		const next: number[] = [];
		for (const pc of threads) {
			if (takes(program[pc] as Step, file[at] as string)) {
				add(next, pc + 1, at + 1);
			}
		}
		threads = next;
	}
	return threads.some((pc) => program[pc]?.op === "match");
};

const compiled = new Map<string, Glob[]>();

const compile = (pattern: string, budget: Budget): Glob[] => {
	let programs = compiled.get(pattern);
	if (!programs) {
		const expanded = expandBraces(pattern.replace(/^\.\//, ""));
		spend(
			budget,
			expanded.reduce((length, glob) => length + glob.length, 0),
		);
		programs = expanded.map(compileGlob);
		if (compiled.size > 1000) compiled.clear();
		compiled.set(pattern, programs);
	}
	return programs;
};

// Throws TOO_LARGE once the budget is spent; `shouldDeploy` is the caller
// that turns that into an answer.
export const isGlobMatch = (
	file: string,
	pattern: string,
	budget: Budget = { left: MAX_MATCH_STEPS },
): boolean => {
	if (pattern.length > MAX_PATTERN_LENGTH) return false;
	const name = file.replace(/^\.\//, "");
	return compile(pattern, budget).some((glob) => runGlob(glob, name, budget));
};

// micromatch(files, patterns).length > 0 semantics: a file counts when it
// matches a positive pattern (or there are only negations) and no negation.
export const matchesAny = (
	files: string[],
	patterns: string[],
	budget: Budget = { left: MAX_MATCH_STEPS },
): boolean => {
	const positive: string[] = [];
	const negative: string[] = [];
	for (const pattern of patterns) {
		if (pattern.startsWith("!") && !pattern.startsWith("!(")) {
			negative.push(pattern.slice(1));
		} else {
			positive.push(pattern);
		}
	}
	return files.some(
		(file) =>
			(positive.length === 0 ||
				positive.some((p) => isGlobMatch(file, p, budget))) &&
			!negative.some((p) => isGlobMatch(file, p, budget)),
	);
};

// No watch paths means every push deploys; a push
// whose changed files are unknown (null) deploys too, and so does one with
// more files and patterns than MAX_MATCH_STEPS covers.
export const shouldDeploy = (
	watchPaths: string[] | null | undefined,
	changedFiles: string[] | null | undefined,
): boolean => {
	if (!watchPaths || watchPaths.length === 0) return true;
	if (changedFiles === null) return true;
	try {
		return matchesAny(changedFiles ?? [], watchPaths);
	} catch (error) {
		if (error === TOO_LARGE) return true;
		throw error;
	}
};
