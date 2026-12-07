/**
 * Markdown task parsing utilities.
 *
 * A "task line" is any list item with a checkbox: `- [ ] ...`, `* [x] ...`, `+ [X] ...`
 * (bullet may be `-`, `*`, or `+`; status char is anything inside the brackets).
 *
 * A task is considered DONE when the status char is `x` or `X`. Any other status
 * (` `, `/`, `-`, `>`, custom letters, etc.) is treated as NOT done. This matches
 * the default behavior of the Obsidian Tasks plugin toggle.
 *
 * "Indent" is measured in visual columns with tab expanded to 4 spaces. Two lines
 * with equal leading whitespace after expansion are considered at the same depth.
 */

/** Regex for a task list line. Captures: 1=leading whitespace, 2=marker, 3=status char. */
export const TASK_LINE_RE = /^(\s*)([-*+])\s+\[([^\]])\]\s?/;

/** Regex for a plain (non-task) list item line. */
export const LIST_LINE_RE = /^(\s*)([-*+])\s+/;

/** Regex for the default `## Done` heading. Case-insensitive on the word "Done". */
export const DONE_HEADING_RE = /^## +Done\s*$/i;

/** True iff `heading` is a usable ATX heading such as `## Done` or `### Archive`. */
export function isValidDoneHeading(heading: string): boolean {
	return /^#{1,6}\s+\S/.test(heading.trim());
}

/**
 * Build a matcher for a user-configured archive heading (e.g. `## Done`,
 * `### Archive`). The heading text is matched case-insensitively, with flexible
 * whitespace between the `#`s and the text and optional trailing whitespace. If
 * `heading` is not a well-formed ATX heading, we fall back to `DONE_HEADING_RE`.
 */
export function buildDoneHeadingRe(heading: string): RegExp {
	const match = heading.match(/^(#{1,6})\s+(.*\S)\s*$/);
	if (!match) return DONE_HEADING_RE;
	const hashes = match[1] ?? "##";
	const text = (match[2] ?? "Done").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`^${hashes} +${text}\\s*$`, "i");
}

/** Any ATX heading (`#`, `##`, `###`, ...). */
export const ANY_HEADING_RE = /^(#{1,6}) +\S.*$/;

export function getHeadingLevel(line: string): number {
	const match = line.match(ANY_HEADING_RE);
	if (!match) return 0;
	return (match[1] ?? "").length;
}

/**
 * Compute the heading path (shallowest-first) that lexically contains the line
 * at `atIdx`. Walks backwards, taking the closest previous heading of every
 * level strictly shallower than any already recorded. The archive marker
 * (`doneHeadingRe`) is skipped so we never duplicate our own section header when
 * preserving context.
 *
 * Example: for a task line following `# Journal` then `## Dailies` then
 * `### Morning`, returns `["# Journal", "## Dailies", "### Morning"]` (trimmed).
 */
export function computeHeadingPath(
	lines: string[],
	atIdx: number,
	doneHeadingRe: RegExp = DONE_HEADING_RE,
	inCodeFence: boolean[] = [],
): string[] {
	const path: string[] = [];
	let deepestSoFar = 7;
	for (let i = atIdx - 1; i >= 0; i--) {
		if (inCodeFence[i]) continue;
		const raw = lines[i] ?? "";
		const level = getHeadingLevel(raw);
		if (level === 0) continue;
		if (level < deepestSoFar) {
			deepestSoFar = level;
			if (!doneHeadingRe.test(raw)) {
				path.unshift(raw.replace(/\s+$/, ""));
			}
		}
	}
	return path;
}

/** Opening/closing line of a fenced code block (``` or ~~~, 3+ chars). */
const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;

/**
 * Mark which lines are part of a fenced code block (including the fence lines
 * themselves). Content inside a code block is literal text: a `- [x]` or a
 * `# heading` there is not a real task or heading and must never be moved or
 * used as heading context.
 *
 * Follows CommonMark closely enough for notes: a fence closes on a line made of
 * the same fence character, at least as long as the opener, with nothing but
 * whitespace after it. An unclosed fence runs to the end of the input.
 */
export function computeCodeFenceMask(lines: string[]): boolean[] {
	const mask: boolean[] = new Array<boolean>(lines.length).fill(false);
	let open: { char: string; len: number } | null = null;
	for (let i = 0; i < lines.length; i++) {
		const match = (lines[i] ?? "").match(FENCE_RE);
		if (open) {
			mask[i] = true;
			const fence = match?.[1] ?? "";
			if (
				fence.startsWith(open.char) &&
				fence.length >= open.len &&
				/^\s*$/.test(match?.[2] ?? "x")
			) {
				open = null;
			}
			continue;
		}
		const fence = match?.[1];
		if (!fence) continue;
		// A backtick fence's info string may not contain backticks.
		if (fence.startsWith("`") && (match?.[2] ?? "").includes("`")) continue;
		open = { char: fence.charAt(0), len: fence.length };
		mask[i] = true;
	}
	return mask;
}

/** Compute visual indent of a line's leading whitespace. Tab = 4 columns. */
export function getIndent(line: string): number {
	let indent = 0;
	for (const ch of line) {
		if (ch === " ") indent += 1;
		else if (ch === "\t") indent += 4;
		else break;
	}
	return indent;
}

export interface TaskInfo {
	indent: number;
	statusChar: string;
	isDone: boolean;
}

/** If the line is a task line, return its info; else null. */
export function parseTaskLine(line: string): TaskInfo | null {
	const match = line.match(TASK_LINE_RE);
	if (!match) return null;
	const leading = match[1] ?? "";
	const statusChar = match[3] ?? " ";
	return {
		indent: getIndent(leading),
		statusChar,
		isDone: statusChar === "x" || statusChar === "X",
	};
}

/** True iff the line is entirely whitespace. */
export function isBlank(line: string): boolean {
	return /^\s*$/.test(line);
}

/**
 * Split raw content into `{frontmatter, body}`. If the file does not begin with a
 * valid `---`-delimited YAML frontmatter block, frontmatter is `""` and body is
 * the entire content.
 *
 * Preserves the exact original text (including trailing newlines) so that
 * `frontmatter + body === content`.
 */
export function splitFrontmatter(content: string): {
	frontmatter: string;
	body: string;
} {
	if (!content.startsWith("---\n") && !content.startsWith("---\r\n")) {
		return { frontmatter: "", body: content };
	}
	// Find the closing `---` on its own line (after the opening one).
	const lines = content.split("\n");
	// lines[0] is "---". Look for the next line that is exactly "---" or "---\r".
	for (let i = 1; i < lines.length; i++) {
		const raw = lines[i] ?? "";
		const stripped = raw.replace(/\r$/, "");
		if (stripped === "---") {
			// Frontmatter is lines[0..i] inclusive; body starts at lines[i+1].
			const frontmatterLines = lines.slice(0, i + 1);
			const bodyLines = lines.slice(i + 1);
			return {
				frontmatter: frontmatterLines.join("\n") + (bodyLines.length > 0 ? "\n" : ""),
				body: bodyLines.join("\n"),
			};
		}
	}
	// No closing delimiter → not valid frontmatter.
	return { frontmatter: "", body: content };
}

/**
 * Quickly test whether the frontmatter (as text) contains `done-task: true`.
 * The plugin main uses Obsidian's metadata cache to make this decision — this
 * helper exists only for unit tests that operate on raw strings.
 */
export function hasDoneTaskFlag(frontmatter: string): boolean {
	// Match `done-task:` followed by whitespace and `true` (case-insensitive on the value).
	// Allow optional quotes around the value.
	return /(^|\n)done-task\s*:\s*["']?true["']?\s*(\r?\n|$)/i.test(frontmatter);
}
