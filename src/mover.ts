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
 *     With `subtasks: "individually"`, a block that is not done may still give
 *     up its finished parts: every sub-task that is ticked together with all of
 *     its own sub-tasks moves on its own, and the open parent lines above it are
 *     COPIED (not moved) so it keeps its place in the tree. Under `## Done`, a
 *     copied parent is merged with an earlier copy of the same parent, so the
 *     finished sub-tasks of one parent collect under a single copy of it. See
 *     `mergeTree`.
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

/**
 * What to do with a task tree that is only partly done.
 *
 * - `whole-tree` (default): a task moves only once it and every sub-task under
 *   it are done, and then the whole tree moves together.
 * - `individually`: every finished sub-task moves as soon as it (and its own
 *   sub-tasks) are done. Its unfinished parent stays where it is, and a copy of
 *   the parent is kept above the sub-task under `## Done`.
 */
export type SubtaskMode = "whole-tree" | "individually";

export interface MoveOptions {
	/** The archive heading to collect done tasks under. Default: `## Done`. */
	doneHeading?: string;
	/** How to treat partly done task trees. Default: `whole-tree`. */
	subtasks?: SubtaskMode;
}

/** Default archive heading, used when no option is supplied. */
export const DEFAULT_DONE_HEADING = "## Done";

/** Default sub-task mode, used when no option is supplied. */
export const DEFAULT_SUBTASK_MODE: SubtaskMode = "whole-tree";

interface BlockSpan {
	start: number;
	end: number;
}

interface CandidateBlock {
	/** Line ranges to remove from the note (sorted, non-overlapping). */
	spans: BlockSpan[];
	path: string[];
	/** Lines to add under the archive heading. */
	lines: string[];
	/** Number of finished task trees this candidate carries. */
	count: number;
}

/** A line plus the lines nested under it (by indent). Blank lines are leaves. */
interface LineNode {
	line: string;
	start: number;
	end: number;
	children: LineNode[];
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
	mode: SubtaskMode,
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
				spans: [span],
				path: computeHeadingPath(preLines, i, doneHeadingRe, inCodeFence),
				lines: preLines.slice(span.start, span.end + 1),
				count: 1,
			});
		} else if (mode === "individually") {
			const partial = extractFinishedSubtrees(preLines, span, inCodeFence);
			if (partial) {
				out.push({
					...partial,
					path: computeHeadingPath(preLines, i, doneHeadingRe, inCodeFence),
				});
			}
		}
		i = span.end + 1;
	}
	return out;
}

/** Parse `lines[from..to)` into a forest of indent-nested nodes. */
function parseForest(lines: string[], from: number, to: number): LineNode[] {
	const out: LineNode[] = [];
	let i = from;
	while (i < to) {
		const line = lines[i] ?? "";
		if (isBlank(line)) {
			out.push({ line, start: i, end: i, children: [] });
			i += 1;
			continue;
		}
		const end = Math.min(extractBlockSpan(lines, i).end, to - 1);
		out.push({ line, start: i, end, children: parseForest(lines, i + 1, end + 1) });
		i = end + 1;
	}
	return out;
}

function flattenForest(nodes: LineNode[]): string[] {
	const out: string[] = [];
	const walk = (n: LineNode): void => {
		out.push(n.line);
		for (const c of n.children) walk(c);
	};
	for (const n of nodes) walk(n);
	return out;
}

/**
 * For a root block that is not done as a whole, find every sub-task that is
 * done together with all of its own sub-tasks (the largest such trees only).
 * Those trees are removed from the note; the lines above them in the tree (the
 * open root, and any parent in between) are copied so the archive shows where
 * each finished sub-task came from. Returns null when nothing is finished.
 */
function extractFinishedSubtrees(
	lines: string[],
	rootSpan: BlockSpan,
	inCodeFence: boolean[],
): Omit<CandidateBlock, "path"> | null {
	const [root] = parseForest(lines, rootSpan.start, rootSpan.end + 1);
	if (!root) return null;

	const spans: BlockSpan[] = [];
	const copied = new Set<number>();
	const visit = (node: LineNode, chain: number[]): void => {
		for (const child of node.children) {
			if (isBlank(child.line)) continue;
			const t = inCodeFence[child.start] ? null : parseTaskLine(child.line);
			if (t?.isDone && isBlockDone(lines, child.start, child.end, inCodeFence)) {
				spans.push({ start: child.start, end: child.end });
				for (const idx of chain) copied.add(idx);
			} else {
				visit(child, [...chain, child.start]);
			}
		}
	};
	visit(root, [root.start]);
	if (spans.length === 0) return null;

	const out: string[] = [];
	let s = 0;
	for (let j = rootSpan.start; j <= rootSpan.end; j++) {
		while (s < spans.length && (spans[s]?.end ?? 0) < j) s += 1;
		const span = spans[s];
		const inMoved = span !== undefined && span.start <= j && j <= span.end;
		if (inMoved || copied.has(j)) out.push(lines[j] ?? "");
	}
	return { spans, lines: out, count: spans.length };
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

/** A task line with its status and Tasks done date stripped, for matching. */
function taskKey(line: string): string {
	return line
		.trim()
		.replace(/^([-*+])\s+\[[^\]]\]/, "$1 [ ]")
		.replace(/\s*\u2705\s*\d{4}-\d{2}-\d{2}/g, "")
		.trimEnd();
}

/**
 * True iff `incoming` is the same line of the same tree as `target`, so the
 * two should become one. An open task (the copied parent of a finished
 * sub-task) matches the same task in any state, which lets a parent that is
 * finished later replace its open copy. Anything else must be an identical
 * line that brings sub-items along: two separate completions of the same
 * recurring task stay two lines.
 */
function canMergeInto(target: LineNode, incoming: LineNode): boolean {
	if (isBlank(target.line) || isBlank(incoming.line)) return false;
	if (getIndent(target.line) !== getIndent(incoming.line)) return false;
	const t = parseTaskLine(target.line);
	const inc = parseTaskLine(incoming.line);
	if (t && inc && !t.isDone) return taskKey(target.line) === taskKey(incoming.line);
	return (
		(t === null) === (inc === null) &&
		target.line.trimEnd() === incoming.line.trimEnd() &&
		incoming.children.some((c) => !isBlank(c.line))
	);
}

/**
 * Merge `incoming` into the first matching node of `siblings`: take the newer
 * line (an open parent may have been ticked since) and merge its children,
 * appending the ones that are new. Returns false when nothing matches.
 */
function mergeTree(siblings: LineNode[], incoming: LineNode): boolean {
	const target = siblings.find((s) => canMergeInto(s, incoming));
	if (!target) return false;
	target.line = incoming.line;
	for (const child of incoming.children) {
		if (isBlank(child.line)) continue;
		if (!mergeTree(target.children, child)) target.children.push(child);
	}
	return true;
}

function mergeCandidatesIntoArea(
	area: { ordered: Group[]; byKey: Map<string, Group> },
	candidates: CandidateBlock[],
	mergeParents: boolean,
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
		let existing = g.content;
		if (mergeParents) {
			// A block whose root is already in this group (as an open copy from
			// an earlier partial move) joins it instead of repeating the parent.
			const forest = parseForest(existing, 0, existing.length);
			let merged = false;
			for (const block of entry.blocks) {
				const [root] = parseForest(block, 0, block.length);
				if (root && mergeTree(forest, root)) merged = true;
				else flattened.push(...block);
			}
			if (merged) existing = flattenForest(forest);
		} else {
			for (const block of entry.blocks) flattened.push(...block);
		}
		// Prepend new blocks at top of the group's content.
		g.content = [...flattened, ...existing];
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
	const mode: SubtaskMode =
		options.subtasks === "individually" ? "individually" : DEFAULT_SUBTASK_MODE;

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

	const candidates = findCandidateBlocks(preLines, doneHeadingRe, preMask, mode);
	if (candidates.length === 0) {
		return { changed: false, content, movedBlockCount: 0 };
	}

	const remaining = exciseBlocks(
		preLines,
		candidates.flatMap((c) => c.spans),
	);
	const trimmedPre = (() => {
		const t = [...remaining];
		while (t.length > 0 && isBlank(t[t.length - 1] ?? "")) t.pop();
		return t;
	})();

	const area = parseMovedArea(movedAreaLines, movedAreaMask);
	mergeCandidatesIntoArea(area, candidates, mode === "individually");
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
		movedBlockCount: candidates.reduce((n, c) => n + c.count, 0),
	};
}
