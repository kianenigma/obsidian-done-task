/**
 * Pure logic for archiving completed root-task blocks under a `## Done` marker
 * while preserving the surrounding heading context.
 *
 * Rules (from the spec, in evaluation order):
 *
 *  1. Only ROOT tasks are candidates. A root task is a task line whose nearest
 *     previous non-blank line with strictly-smaller indent is NOT a task.
 *     (Tasks nested under another task are never candidates on their own.)
 *
 *  2. A root task's BLOCK is the task line plus every subsequent line with
 *     indent strictly greater than the root's indent, plus any blank lines
 *     sandwiched between such deeper-indented lines.
 *
 *  3. A block is "done" iff its root task is `[x]`/`[X]` AND every task line
 *     inside the block is `[x]`/`[X]`. Non-task lines inside the block do not
 *     affect done-ness.
 *
 *  4. For every done block, we compute its heading PATH: the sequence of ATX
 *     headings (shallowest-first, closest per level) that lexically contains
 *     the block, with any `## Done` heading skipped. See `computeHeadingPath`.
 *
 *  5. Done blocks are removed from the pre-Done area and merged into GROUPS
 *     under `## Done`. Groups are keyed by path:
 *       - The headless group (path = []) is emitted directly after the marker.
 *       - Each non-headless group is emitted as its verbatim heading path lines
 *         followed by its content.
 *     A pre-existing group with the same path in the moved area is APPENDED-to
 *     (new blocks prepended at the top of the group's content), not duplicated.
 *
 *  6. If no `## Done` marker exists yet, one is appended at end-of-file before
 *     the groups.
 *
 *  7. Content already under `## Done` (the "moved area") is never re-scanned
 *     for new candidates, guaranteeing idempotency.
 *
 *  8. Frontmatter is preserved verbatim.
 *
 *  9. Lines inside fenced code blocks are literal text: they are never task
 *     candidates, never headings, and never the archive marker.
 *
 * 10. CRLF files are processed as LF and written back as CRLF.
 */

import {
	buildDoneHeadingRe,
	computeCodeFenceMask,
	computeHeadingPath,
	getHeadingLevel,
	getIndent,
	isBlank,
	isValidDoneHeading,
	parseTaskLine,
	splitFrontmatter,
} from "./parser";

export interface MoveResult {
	changed: boolean;
	content: string;
	movedBlockCount: number;
}

export interface MoveOptions {
	/** The archive heading to collect done tasks under. Default: `## Done`. */
	doneHeading?: string;
}

/** Default archive heading, used when no option is supplied. */
export const DEFAULT_DONE_HEADING = "## Done";

interface BlockSpan {
	start: number;
	end: number;
}

interface CandidateBlock {
	span: BlockSpan;
	path: string[];
	lines: string[];
}

interface Group {
	path: string[];
	key: string;
	content: string[];
}

// ---------------------------------------------------------------- utilities --

function findDoneHeading(
	lines: string[],
	doneHeadingRe: RegExp,
	inCodeFence: boolean[],
): number {
	for (let i = 0; i < lines.length; i++) {
		if (inCodeFence[i]) continue;
		if (doneHeadingRe.test(lines[i] ?? "")) return i;
	}
	return -1;
}

function findLogicalParent(
	lines: string[],
	taskIdx: number,
	inCodeFence: boolean[],
): number {
	const target = getIndent(lines[taskIdx] ?? "");
	for (let i = taskIdx - 1; i >= 0; i--) {
		const line = lines[i] ?? "";
		if (isBlank(line) || inCodeFence[i]) continue;
		if (getIndent(line) < target) return i;
	}
	return -1;
}

function extractBlockSpan(lines: string[], rootIdx: number): BlockSpan {
	const rootIndent = getIndent(lines[rootIdx] ?? "");
	let end = rootIdx;
	for (let i = rootIdx + 1; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (isBlank(line)) continue;
		if (getIndent(line) > rootIndent) end = i;
		else break;
	}
	return { start: rootIdx, end };
}

function isBlockDone(
	lines: string[],
	start: number,
	end: number,
	inCodeFence: boolean[],
): boolean {
	for (let i = start; i <= end; i++) {
		if (inCodeFence[i]) continue;
		const t = parseTaskLine(lines[i] ?? "");
		if (t && !t.isDone) return false;
	}
	return true;
}

function pathKey(path: string[]): string {
	return JSON.stringify(path.map((h) => h.trim()));
}

function trimSurroundingBlanks(lines: string[]): string[] {
	let start = 0;
	let end = lines.length;
	while (start < end && isBlank(lines[start] ?? "")) start += 1;
	while (end > start && isBlank(lines[end - 1] ?? "")) end -= 1;
	return lines.slice(start, end);
}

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

function splitBodyLines(body: string): {
	lines: string[];
	endsWithNewline: boolean;
} {
	if (body === "") return { lines: [], endsWithNewline: false };
	const endsWithNewline = body.endsWith("\n");
	const raw = body.split("\n");
	if (endsWithNewline) raw.pop();
	return { lines: raw, endsWithNewline };
}

function joinBodyLines(lines: string[], endsWithNewline: boolean): string {
	if (lines.length === 0) return endsWithNewline ? "\n" : "";
	return lines.join("\n") + (endsWithNewline ? "\n" : "");
}

// --------------------------------------------------- candidate identification

function findCandidateBlocks(
	preLines: string[],
	doneHeadingRe: RegExp,
	inCodeFence: boolean[],
): CandidateBlock[] {
	const out: CandidateBlock[] = [];
	let i = 0;
	while (i < preLines.length) {
		const task = inCodeFence[i] ? null : parseTaskLine(preLines[i] ?? "");
		if (!task) {
			i += 1;
			continue;
		}
		const parentIdx = findLogicalParent(preLines, i, inCodeFence);
		const parentIsTask =
			parentIdx >= 0 && parseTaskLine(preLines[parentIdx] ?? "") !== null;
		if (parentIsTask) {
			i += 1;
			continue;
		}
		const span = extractBlockSpan(preLines, i);
		if (task.isDone && isBlockDone(preLines, span.start, span.end, inCodeFence)) {
			out.push({
				span,
				path: computeHeadingPath(preLines, i, doneHeadingRe, inCodeFence),
				lines: preLines.slice(span.start, span.end + 1),
			});
			i = span.end + 1;
		} else {
			i = span.end + 1;
		}
	}
	return out;
}

function exciseBlocks(lines: string[], spans: BlockSpan[]): string[] {
	const remaining: string[] = [];
	let cursor = 0;
	for (const span of spans) {
		for (let j = cursor; j < span.start; j++) remaining.push(lines[j] ?? "");
		cursor = span.end + 1;
	}
	for (let j = cursor; j < lines.length; j++) remaining.push(lines[j] ?? "");
	return remaining;
}

// ----------------------------------------------------------- moved-area model

function parseMovedArea(
	lines: string[],
	inCodeFence: boolean[],
): { ordered: Group[]; byKey: Map<string, Group> } {
	const headless: Group = { path: [], key: pathKey([]), content: [] };
	const ordered: Group[] = [headless];
	const byKey = new Map<string, Group>([[headless.key, headless]]);

	const currentPath: string[] = [];
	let current: Group = headless;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const level = inCodeFence[i] ? 0 : getHeadingLevel(line);
		if (level > 0) {
			while (
				currentPath.length > 0 &&
				getHeadingLevel(currentPath[currentPath.length - 1] ?? "") >= level
			) {
				currentPath.pop();
			}
			currentPath.push(line.replace(/\s+$/, ""));
			const key = pathKey(currentPath);
			let g = byKey.get(key);
			if (!g) {
				g = { path: [...currentPath], key, content: [] };
				ordered.push(g);
				byKey.set(key, g);
			}
			current = g;
		} else {
			current.content.push(line);
		}
	}
	// Trim each group's content of surrounding blanks so re-emission is stable.
	for (const g of ordered) g.content = trimSurroundingBlanks(g.content);
	return { ordered, byKey };
}

function mergeCandidatesIntoArea(
	area: { ordered: Group[]; byKey: Map<string, Group> },
	candidates: CandidateBlock[],
): void {
	// Bucket candidates by path key, preserving original file order within each bucket.
	const buckets = new Map<string, { path: string[]; blocks: string[][] }>();
	for (const cand of candidates) {
		const key = pathKey(cand.path);
		let entry = buckets.get(key);
		if (!entry) {
			entry = { path: cand.path.map((h) => h.replace(/\s+$/, "")), blocks: [] };
			buckets.set(key, entry);
		}
		entry.blocks.push(cand.lines);
	}

	for (const [key, entry] of buckets) {
		let g = area.byKey.get(key);
		if (!g) {
			g = { path: entry.path, key, content: [] };
			area.ordered.push(g);
			area.byKey.set(key, g);
		}
		const flattened: string[] = [];
		for (const block of entry.blocks) flattened.push(...block);
		// Prepend new blocks at top of the group's content.
		g.content = [...flattened, ...g.content];
	}
}

function isPrefixOfAnotherGroup(g: Group, groups: Group[]): boolean {
	const key = g.path.map((h) => h.trim());
	return groups.some(
		(other) =>
			other !== g &&
			other.path.length > key.length &&
			key.every((h, i) => (other.path[i] ?? "").trim() === h),
	);
}

function emitMovedArea(area: { ordered: Group[] }): string[] {
	const out: string[] = [];
	for (let i = 0; i < area.ordered.length; i++) {
		const g = area.ordered[i];
		if (!g) continue;
		if (g.path.length === 0) {
			if (g.content.length === 0) continue;
			out.push("");
			out.push(...g.content);
		} else {
			// Re-parsing "# A\n## B\n- task" yields an empty "# A" group that is
			// only the prefix of "# A / ## B". It is already printed as part of
			// that group's path, so emitting it again would add a stray heading.
			if (g.content.length === 0 && isPrefixOfAnotherGroup(g, area.ordered)) continue;
			out.push("");
			for (const h of g.path) out.push(h);
			if (g.content.length > 0) {
				out.push(...g.content);
			}
		}
	}
	return out;
}

// -------------------------------------------------------------------- public

export function moveDoneTasks(
	content: string,
	options: MoveOptions = {},
): MoveResult {
	// Work on LF internally; write CRLF files back as CRLF.
	const usesCrlf = content.includes("\r\n");
	const normalized = usesCrlf ? content.replace(/\r\n/g, "\n") : content;
	const result = moveDoneTasksLf(normalized, options);
	if (!result.changed) return { changed: false, content, movedBlockCount: 0 };
	const out = usesCrlf ? result.content.replace(/\n/g, "\r\n") : result.content;
	return {
		changed: out !== content,
		content: out,
		movedBlockCount: result.movedBlockCount,
	};
}

function moveDoneTasksLf(content: string, options: MoveOptions): MoveResult {
	// An unusable heading (e.g. "Done" without `#`) could never be found again
	// on the next run, so it would be re-added every time. Fall back instead.
	const requested = options.doneHeading?.trim() ?? "";
	const doneHeading = isValidDoneHeading(requested)
		? requested
		: DEFAULT_DONE_HEADING;
	const doneHeadingRe = buildDoneHeadingRe(doneHeading);

	const { frontmatter, body } = splitFrontmatter(content);
	const { lines } = splitBodyLines(body);
	const inCodeFence = computeCodeFenceMask(lines);

	const doneHeadingIdx = findDoneHeading(lines, doneHeadingRe, inCodeFence);
	const preLines =
		doneHeadingIdx >= 0 ? lines.slice(0, doneHeadingIdx) : [...lines];
	const preMask =
		doneHeadingIdx >= 0 ? inCodeFence.slice(0, doneHeadingIdx) : inCodeFence;
	const doneHeadingLine =
		doneHeadingIdx >= 0 ? lines[doneHeadingIdx] ?? doneHeading : doneHeading;
	const movedAreaLines =
		doneHeadingIdx >= 0 ? lines.slice(doneHeadingIdx + 1) : [];
	const movedAreaMask =
		doneHeadingIdx >= 0 ? inCodeFence.slice(doneHeadingIdx + 1) : [];

	const candidates = findCandidateBlocks(preLines, doneHeadingRe, preMask);
	if (candidates.length === 0) {
		return { changed: false, content, movedBlockCount: 0 };
	}

	const remaining = exciseBlocks(preLines, candidates.map((c) => c.span));
	const trimmedPre = (() => {
		const t = [...remaining];
		while (t.length > 0 && isBlank(t[t.length - 1] ?? "")) t.pop();
		return t;
	})();

	const area = parseMovedArea(movedAreaLines, movedAreaMask);
	mergeCandidatesIntoArea(area, candidates);
	const emittedArea = emitMovedArea(area);

	const assembled: string[] = [];
	assembled.push(...trimmedPre);
	if (assembled.length > 0) assembled.push("");
	assembled.push(doneHeadingLine);
	assembled.push(...emittedArea);

	const finalLines = collapseBlankRuns(assembled);
	// Always end with a newline: the archive section is the file's tail.
	const newBody = joinBodyLines(finalLines, true);
	const newContent = frontmatter + newBody;
	return {
		changed: newContent !== content,
		content: newContent,
		movedBlockCount: candidates.length,
	};
}
