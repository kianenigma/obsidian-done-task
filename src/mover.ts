/**
 * Pure logic for moving completed root-task blocks under a `## Done` heading.
 *
 * Rules (from the spec):
 *
 *  1. Only ROOT tasks are candidates for moving. A root task is a task line whose
 *     nearest previous non-blank line with strictly-smaller indent is NOT a task.
 *     (I.e. tasks nested under another task are never candidates on their own.)
 *
 *  2. A root task's BLOCK includes the root task line and every subsequent line
 *     with indent strictly greater than the root's indent, plus any blank lines
 *     sandwiched between such deeper-indented lines.
 *
 *  3. A block is "done" iff the root task is `[x]`/`[X]` AND every task line
 *     inside the block is `[x]`/`[X]`. Non-task lines inside the block do not
 *     affect done-ness.
 *
 *  4. Done blocks are moved (in original order) to the TOP of the section under
 *     the `## Done` heading. If no `## Done` heading exists, one is appended at
 *     the very end of the file.
 *
 *  5. Content already under `## Done` is never re-scanned (idempotency).
 *
 *  6. Frontmatter is preserved verbatim.
 */

import {
	ANY_HEADING_RE,
	DONE_HEADING_RE,
	getIndent,
	isBlank,
	parseTaskLine,
	splitFrontmatter,
} from "./parser";

export interface MoveResult {
	/** True iff `content` differs from the input. */
	changed: boolean;
	/** New file content (== input content when `changed === false`). */
	content: string;
	/** Number of root task blocks that were moved. */
	movedBlockCount: number;
}

/** Locate the `## Done` heading line index in `bodyLines`, or -1. */
function findDoneHeading(bodyLines: string[]): number {
	for (let i = 0; i < bodyLines.length; i++) {
		if (DONE_HEADING_RE.test(bodyLines[i] ?? "")) return i;
	}
	return -1;
}

/**
 * Find the nearest previous non-blank line with strictly smaller indent than
 * the task at `taskIdx`. Returns its index in `lines` or -1 if none.
 */
function findLogicalParent(lines: string[], taskIdx: number): number {
	const target = getIndent(lines[taskIdx] ?? "");
	for (let i = taskIdx - 1; i >= 0; i--) {
		const line = lines[i] ?? "";
		if (isBlank(line)) continue;
		if (getIndent(line) < target) return i;
	}
	return -1;
}

interface BlockSpan {
	/** Inclusive start line index in `bodyLines`. */
	start: number;
	/** Inclusive end line index in `bodyLines`. */
	end: number;
}

/**
 * Given a root task at `rootIdx`, return the block span (inclusive) covering the
 * root and all its indented descendants. Blank lines sandwiched between deeper
 * content are included; blank lines followed by shallower content are not.
 */
function extractBlockSpan(lines: string[], rootIdx: number): BlockSpan {
	const rootIndent = getIndent(lines[rootIdx] ?? "");
	let end = rootIdx;
	let pendingBlanks = 0;
	for (let i = rootIdx + 1; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (isBlank(line)) {
			pendingBlanks += 1;
			continue;
		}
		if (getIndent(line) > rootIndent) {
			end = i;
			pendingBlanks = 0;
		} else {
			// Shallower content ends the block; any buffered blanks stay OUT.
			break;
		}
	}
	// `end` already advanced past any pending blanks by construction above.
	return { start: rootIdx, end };
}

/** True iff every task line in `lines[start..end]` (inclusive) is `[x]`/`[X]`. */
function isBlockDone(lines: string[], start: number, end: number): boolean {
	for (let i = start; i <= end; i++) {
		const task = parseTaskLine(lines[i] ?? "");
		if (task && !task.isDone) return false;
	}
	return true;
}

/**
 * Scan `bodyLines[0..limit)` (exclusive) and return the block spans of every
 * root task whose block is fully done. Spans are non-overlapping and returned
 * in ascending order.
 */
function findDoneRootBlocks(bodyLines: string[], limit: number): BlockSpan[] {
	const blocks: BlockSpan[] = [];
	let i = 0;
	while (i < limit) {
		const task = parseTaskLine(bodyLines[i] ?? "");
		if (!task) {
			i += 1;
			continue;
		}
		// Is this a root task? Its logical parent must be non-task (or absent).
		const parentIdx = findLogicalParent(bodyLines, i);
		const parentIsTask =
			parentIdx >= 0 && parseTaskLine(bodyLines[parentIdx] ?? "") !== null;
		if (parentIsTask) {
			i += 1;
			continue;
		}
		const span = extractBlockSpan(bodyLines, i);
		// Guard: don't cross the `limit` (## Done heading) boundary.
		const clampedEnd = Math.min(span.end, limit - 1);
		const effective: BlockSpan = { start: span.start, end: clampedEnd };
		if (task.isDone && isBlockDone(bodyLines, effective.start, effective.end)) {
			blocks.push(effective);
			i = effective.end + 1;
		} else {
			i = effective.end + 1;
		}
	}
	return blocks;
}

/**
 * Delete the given (non-overlapping, ascending) spans from `lines`. Returns the
 * remaining lines and the concatenated removed lines (preserving relative order).
 */
function excise(
	lines: string[],
	spans: BlockSpan[],
): { remaining: string[]; removed: string[] } {
	const removed: string[] = [];
	const remaining: string[] = [];
	let cursor = 0;
	for (const span of spans) {
		for (let j = cursor; j < span.start; j++) remaining.push(lines[j] ?? "");
		for (let j = span.start; j <= span.end; j++) removed.push(lines[j] ?? "");
		cursor = span.end + 1;
	}
	for (let j = cursor; j < lines.length; j++) remaining.push(lines[j] ?? "");
	return { remaining, removed };
}

/**
 * Collapse runs of 2+ consecutive blank lines into a single blank line. Applied
 * only after we've excised content, so we don't rewrite unrelated files. This
 * cleans up the doubled blank line that appears when a block sat between two
 * paragraph breaks and we remove the middle chunk.
 */
function collapseBlankRuns(lines: string[]): string[] {
	const out: string[] = [];
	let prevBlank = false;
	for (const line of lines) {
		const blank = isBlank(line);
		if (blank && prevBlank) continue;
		out.push(line);
		prevBlank = blank;
	}
	return out;
}

/**
 * Insert `movedLines` immediately after the `## Done` heading at
 * `doneHeadingIdx` in `lines`. If the existing done section has content on the
 * next line, a single blank separator is inserted between the moved block and
 * the existing content. The done heading itself is preserved verbatim.
 */
function insertUnderDoneHeading(
	lines: string[],
	doneHeadingIdx: number,
	movedLines: string[],
): string[] {
	const before = lines.slice(0, doneHeadingIdx + 1); // up to & including `## Done`
	const after = lines.slice(doneHeadingIdx + 1);

	// Trim exactly one leading blank line from `after` (if any) — we'll re-add
	// a single blank separator between our inserted block and existing content.
	// This keeps things tidy on repeated runs.
	const afterTrimmed = [...after];
	while (afterTrimmed.length > 0 && isBlank(afterTrimmed[0] ?? "")) {
		afterTrimmed.shift();
	}

	const inserted: string[] = [];
	if (afterTrimmed.length === 0) {
		// Empty done section — just place moved lines after the heading with a
		// blank separator for readability.
		inserted.push("");
		inserted.push(...movedLines);
	} else {
		inserted.push("");
		inserted.push(...movedLines);
		inserted.push("");
		inserted.push(...afterTrimmed);
	}
	return [...before, ...inserted];
}

/**
 * Append a fresh `## Done` heading at the end of `lines` and place `movedLines`
 * beneath it. Ensures exactly one blank line before the new heading.
 */
function appendDoneHeading(lines: string[], movedLines: string[]): string[] {
	const trimmed = [...lines];
	// Strip trailing blank lines.
	while (trimmed.length > 0 && isBlank(trimmed[trimmed.length - 1] ?? "")) {
		trimmed.pop();
	}
	const result: string[] = [...trimmed];
	if (result.length > 0) result.push(""); // blank line before heading
	result.push("## Done");
	result.push("");
	result.push(...movedLines);
	return result;
}

/**
 * Trim the trailing empty entry that arises from `split("\n")` on content that
 * ends with a newline. Returns whether the original body ended with a newline.
 */
function splitBodyLines(body: string): { lines: string[]; endsWithNewline: boolean } {
	if (body === "") return { lines: [], endsWithNewline: false };
	const endsWithNewline = body.endsWith("\n");
	const raw = body.split("\n");
	if (endsWithNewline) raw.pop(); // drop the empty tail produced by trailing \n
	return { lines: raw, endsWithNewline };
}

/** Rejoin lines into a body string, restoring the trailing newline if needed. */
function joinBodyLines(lines: string[], endsWithNewline: boolean): string {
	if (lines.length === 0) return endsWithNewline ? "\n" : "";
	return lines.join("\n") + (endsWithNewline ? "\n" : "");
}

/**
 * Public API. Transform a note's content by moving every fully-done root-task
 * block under `## Done`. Frontmatter is preserved. If nothing changes, returns
 * `changed: false` and the exact input string.
 */
export function moveDoneTasks(content: string): MoveResult {
	const { frontmatter, body } = splitFrontmatter(content);
	const { lines: bodyLines, endsWithNewline } = splitBodyLines(body);

	let doneHeadingIdx = findDoneHeading(bodyLines);
	// Scan only content BEFORE the done heading (or all content if none yet).
	const scanLimit = doneHeadingIdx >= 0 ? doneHeadingIdx : bodyLines.length;
	const doneBlocks = findDoneRootBlocks(bodyLines, scanLimit);

	if (doneBlocks.length === 0) {
		return { changed: false, content, movedBlockCount: 0 };
	}

	const { remaining, removed } = excise(bodyLines, doneBlocks);

	// After excision, the ## Done heading index may have shifted. Recompute.
	doneHeadingIdx = findDoneHeading(remaining);

	// Clean the removed lines: strip any trailing blank lines to avoid stacking
	// blanks between successive moves.
	const cleanedMoved = [...removed];
	while (cleanedMoved.length > 0 && isBlank(cleanedMoved[cleanedMoved.length - 1] ?? "")) {
		cleanedMoved.pop();
	}
	// Also strip trailing blanks from the remaining body so we don't accumulate
	// gaps where blocks used to be.
	// (We only trim the *very* end so we don't collapse legitimate paragraph
	// breaks elsewhere.)
	while (remaining.length > 0 && isBlank(remaining[remaining.length - 1] ?? "")) {
		remaining.pop();
	}

	const assembled =
		doneHeadingIdx >= 0
			? insertUnderDoneHeading(remaining, doneHeadingIdx, cleanedMoved)
			: appendDoneHeading(remaining, cleanedMoved);
	const finalBodyLines = collapseBlankRuns(assembled);

	const newBody = joinBodyLines(finalBodyLines, endsWithNewline || true);
	const newContent = frontmatter + newBody;
	return {
		changed: newContent !== content,
		content: newContent,
		movedBlockCount: doneBlocks.length,
	};
}

// Re-export helpers used by tests.
export { ANY_HEADING_RE, DONE_HEADING_RE };
