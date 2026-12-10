/** One line of a unified diff. `oldNo` and `newNo` are 1-based line numbers
    in the old and new text; a removed line has no `newNo`, an added one no
    `oldNo`. */
export type DiffLine =
	| { kind: "same"; text: string; oldNo: number; newNo: number }
	| { kind: "removed"; text: string; oldNo: number }
	| { kind: "added"; text: string; newNo: number };

/** What the view shows: runs of lines, and unchanged stretches folded into
    one row until opened. `id` stays the same for the same diff. */
export type DiffBlock =
	| { type: "lines"; lines: DiffLine[] }
	| { type: "folded"; id: string; lines: DiffLine[] };

const splitLines = (text: string): string[] => {
	if (text === "") return [];
	const lines = text.split(/\r?\n/);
	// A final newline ends the last line rather than starting an empty one.
	if (lines.at(-1) === "") lines.pop();
	return lines;
};

// Myers' O(ND) shortest edit script over the lines between the common
// prefix and suffix, which most edits of a compose file leave long.
const middleDiff = (a: string[], b: string[]): ("same" | "del" | "add")[] => {
	const n = a.length;
	const m = b.length;
	const max = n + m;
	const offset = max + 1;
	const v = new Int32Array(2 * max + 3);
	const trace: Int32Array[] = [];
	outer: for (let d = 0; d <= max; d++) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			let x =
				k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
					? v[offset + k + 1]!
					: v[offset + k - 1]! + 1;
			let y = x - k;
			while (x < n && y < m && a[x] === b[y]) {
				x++;
				y++;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) break outer;
		}
	}
	const ops: ("same" | "del" | "add")[] = [];
	let x = n;
	let y = m;
	for (let d = trace.length - 1; d >= 0; d--) {
		const prev = trace[d]!;
		const k = x - y;
		const down =
			k === -d || (k !== d && prev[offset + k - 1]! < prev[offset + k + 1]!);
		const prevK = down ? k + 1 : k - 1;
		const prevX = d === 0 ? 0 : prev[offset + prevK]!;
		const prevY = prevX - prevK;
		while (x > prevX && y > prevY) {
			ops.push("same");
			x--;
			y--;
		}
		if (d === 0) break;
		ops.push(down ? "add" : "del");
		if (down) y--;
		else x--;
	}
	return ops.reverse();
};

/** A line diff of `before` and `after`: removed lines before the added
    lines that replace them. */
export function diffLines(before: string, after: string): DiffLine[] {
	const a = splitLines(before);
	const b = splitLines(after);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		start++;
	}
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}
	const ops = [
		...Array<"same">(start).fill("same"),
		...middleDiff(a.slice(start, endA), b.slice(start, endB)),
		...Array<"same">(a.length - endA).fill("same"),
	];
	const out: DiffLine[] = [];
	let i = 0;
	let j = 0;
	// Within a run of changes, removals come first.
	let removed: DiffLine[] = [];
	let added: DiffLine[] = [];
	const flush = () => {
		out.push(...removed, ...added);
		removed = [];
		added = [];
	};
	for (const op of ops) {
		if (op === "same") {
			flush();
			out.push({ kind: "same", text: a[i]!, oldNo: i + 1, newNo: j + 1 });
			i++;
			j++;
		} else if (op === "del") {
			removed.push({ kind: "removed", text: a[i]!, oldNo: i + 1 });
			i++;
		} else {
			added.push({ kind: "added", text: b[j]!, newNo: j + 1 });
			j++;
		}
	}
	flush();
	return out;
}

/** Lines removed plus lines added. */
export function changedLineCount(lines: readonly DiffLine[]): number {
	return lines.filter((line) => line.kind !== "same").length;
}

/** Splits a diff into what is shown and the unchanged stretches folded
    away: `context` lines stay visible around each change, and a stretch
    is folded only when it hides more than `minFold` lines. */
export function foldUnchanged(
	lines: readonly DiffLine[],
	{ context = 3, minFold = 4 }: { context?: number; minFold?: number } = {},
): DiffBlock[] {
	const near = new Array<boolean>(lines.length).fill(false);
	lines.forEach((line, index) => {
		if (line.kind === "same") return;
		const from = Math.max(0, index - context);
		const to = Math.min(lines.length - 1, index + context);
		for (let k = from; k <= to; k++) near[k] = true;
	});
	const blocks: DiffBlock[] = [];
	let shown: DiffLine[] = [];
	let index = 0;
	while (index < lines.length) {
		if (near[index]) {
			shown.push(lines[index]!);
			index++;
			continue;
		}
		let end = index;
		while (end < lines.length && !near[end]) end++;
		const stretch = lines.slice(index, end);
		if (stretch.length >= minFold) {
			if (shown.length > 0) blocks.push({ type: "lines", lines: shown });
			shown = [];
			const first = stretch[0] as Extract<DiffLine, { kind: "same" }>;
			blocks.push({ type: "folded", id: `${first.oldNo}`, lines: stretch });
		} else {
			shown.push(...stretch);
		}
		index = end;
	}
	if (shown.length > 0) blocks.push({ type: "lines", lines: shown });
	return blocks;
}
