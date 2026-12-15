import {
	isAlias,
	isCollection,
	isMap,
	isPair,
	isScalar,
	LineCounter,
	parseDocument,
	type Scalar,
	type YAMLMap,
	type YAMLSeq,
} from "yaml";

// The panel's cap on a stored compose file (MAX_COMPOSE_FILE in
// compose/lib.ts). A file the agent reads from a repository or a server is
// held to the same size.
export const MAX_YAML_CHARS = 512 * 1024;

// The same cap on the file with its aliases and merge keys written out,
// counted as one per value plus the characters of its text. A file without
// anchors has at most one of each per character, so it cannot reach this
// within MAX_YAML_CHARS, and a file that does reach it would be larger than
// MAX_YAML_CHARS written out.
export const MAX_YAML_EXPANDED = 2 * MAX_YAML_CHARS;

// The file is past a limit, as opposed to not being YAML. The message is a
// sentence for whoever wrote the file.
export class YamlLimitError extends Error {}

type Anchored = Scalar | YAMLMap | YAMLSeq;

// Parses YAML that a member or a repository supplied, in time linear in the
// text plus MAX_YAML_EXPANDED. yaml 2.8.3 alone is not bounded: maxAliasCount
// does not count merge keys, each `<<` converts its source again and walks
// the whole document to find it, and the duplicate-key check compares every
// key with all the earlier ones. So the document is measured before it is
// converted, each alias is pointed at its anchor once, and duplicate keys are
// found with a set. A key that is itself a mapping or a sequence is written
// back out as text, with a pass over every anchor of the document for each
// one, so it is refused: compose and Traefik take no such key either.
export const parseYaml = (
	text: string,
	options: { merge: boolean },
): unknown => {
	if (text.length > MAX_YAML_CHARS) {
		throw new YamlLimitError(
			`The file is larger than ${MAX_YAML_CHARS / 1024} KiB, the largest YAML file the panel reads.`,
		);
	}
	const lineCounter = new LineCounter();
	const doc = parseDocument(text, {
		merge: options.merge,
		uniqueKeys: false,
		lineCounter,
	});
	if (doc.errors[0]) throw doc.errors[0];

	const anchors = new Map<string, Anchored>();
	// What a finished anchor comes to once the aliases and merge keys inside
	// it are written out, in the units of MAX_YAML_EXPANDED.
	const sizes = new Map<Anchored, number>();

	const requireUniqueKeys = (map: YAMLMap) => {
		const keys = new Set<unknown>();
		for (const { key } of map.items) {
			if (!isScalar(key)) continue;
			if (keys.has(key.value)) {
				const line = key.range ? lineCounter.linePos(key.range[0]).line : 0;
				throw new Error(
					`Map keys must be unique: ${String(key.value)} is repeated on line ${line}`,
				);
			}
			keys.add(key.value);
		}
	};

	// A key whose value the library keeps as an object, written directly or
	// as an alias. A date becomes text on its own.
	const requirePlainKey = (key: unknown) => {
		const node = isAlias(key) ? anchors.get(key.source) : key;
		const plain =
			!isCollection(node) &&
			!(
				isScalar(node) &&
				node.value !== null &&
				typeof node.value === "object" &&
				!(node.value instanceof Date)
			);
		if (plain) return;
		const range = (key as { range?: [number, number, number] | null }).range;
		const line = range ? lineCounter.linePos(range[0]).line : 0;
		throw new Error(
			`Map keys must be plain values: the key on line ${line} is a mapping, a sequence or binary data`,
		);
	};

	// Walks in the order the library resolves aliases in: an alias means the
	// last anchor of its name that starts before it.
	const measure = (node: unknown): number => {
		if (isPair(node)) {
			requirePlainKey(node.key);
			return measure(node.key) + measure(node.value);
		}
		if (isAlias(node)) {
			const target = anchors.get(node.source);
			node.resolve = () => target;
			// The library reports an alias without an anchor itself.
			if (!target) return 1;
			const size = sizes.get(target);
			if (size === undefined) {
				throw new Error(`The anchor &${node.source} is used inside itself`);
			}
			return size;
		}
		if (!isCollection(node) && !isScalar(node)) return 1;
		if (node.anchor) anchors.set(node.anchor, node);
		let size = 1;
		if (isCollection(node)) {
			if (isMap(node)) requireUniqueKeys(node);
			for (const item of node.items) size += measure(item);
			if (size > MAX_YAML_EXPANDED) {
				throw new YamlLimitError(
					`Once its anchors and merge keys (<<) are written out, the file is larger than ${MAX_YAML_CHARS / 1024} KiB, the largest YAML file the panel reads. Repeat fewer or smaller blocks, or nest fewer anchors inside each other.`,
				);
			}
		} else if (typeof node.value === "string") {
			size += node.value.length;
		}
		if (node.anchor) sizes.set(node, size);
		return size;
	};
	measure(doc.contents);

	// The limit above replaces the library's alias count, which refuses an
	// anchor used more than 100 times however small it is.
	return doc.toJS({ maxAliasCount: -1 });
};
