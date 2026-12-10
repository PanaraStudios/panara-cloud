// A job's command can print without end (`yes` in a schedule); the shared
// agent keeps only the tail so one tenant can't exhaust its memory.
export const MAX_EXEC_OUTPUT_CHARS = 8 * 1024 * 1024;

export class OutputTail {
	private text = "";
	private dropped = 0;

	constructor(private readonly limit = MAX_EXEC_OUTPUT_CHARS) {}

	append(chunk: string) {
		this.text += chunk;
		// Trimming in batches keeps a stream of small chunks from copying the
		// whole tail on every append.
		if (this.text.length > this.limit * 1.25) this.trim();
	}

	value() {
		this.trim();
		return this.dropped
			? `[${this.dropped} characters of earlier output omitted]\n${this.text}`
			: this.text;
	}

	private trim() {
		const excess = this.text.length - this.limit;
		if (excess <= 0) return;
		this.dropped += excess;
		this.text = this.text.slice(excess);
	}
}

// A server its organization controls can send text without a newline for as
// long as it likes. A `docker events` line is a kilobyte or two, more with
// many labels.
export const MAX_LINE_CHARS = 256 * 1024;

// Splits a stream into lines, searching only what just arrived. A line
// longer than the limit is dropped up to its newline, reported once per
// stream, and the lines after it carry on.
export class LineSplitter {
	private pending = "";
	private dropping = false;
	private reported = false;

	constructor(
		private readonly onLine: (line: string) => void,
		private readonly onDropped: () => void,
		private readonly limit = MAX_LINE_CHARS,
	) {}

	push(text: string) {
		let start = 0;
		for (;;) {
			const end = text.indexOf("\n", start);
			if (end === -1) break;
			this.take(text.slice(start, end));
			if (!this.dropping) this.onLine(this.pending);
			this.pending = "";
			this.dropping = false;
			start = end + 1;
		}
		this.take(text.slice(start));
	}

	// What the stream ended with after its last newline.
	rest() {
		return this.dropping ? "" : this.pending;
	}

	private take(piece: string) {
		if (this.dropping) return;
		if (this.pending.length + piece.length <= this.limit) {
			this.pending += piece;
			return;
		}
		this.pending = "";
		this.dropping = true;
		if (!this.reported) {
			this.reported = true;
			this.onDropped();
		}
	}
}
