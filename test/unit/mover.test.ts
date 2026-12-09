import { describe, it, expect } from "vitest";
import { moveDoneTasks } from "../../src/mover";
import { hasDoneTaskFlag, splitFrontmatter } from "../../src/parser";

// A tiny helper: build a markdown string from template literal lines. Ensures
// LF endings and a single trailing newline (matches typical Obsidian output).
function md(...lines: string[]): string {
	return lines.join("\n") + "\n";
}

describe("splitFrontmatter", () => {
	it("returns empty frontmatter when there is none", () => {
		const c = md("# Title", "", "- [x] task");
		const { frontmatter, body } = splitFrontmatter(c);
		expect(frontmatter).toBe("");
		expect(body).toBe(c);
	});

	it("splits a well-formed frontmatter block", () => {
		const c = md("---", "done-task: true", "---", "# Title", "- [x] task");
		const { frontmatter, body } = splitFrontmatter(c);
		expect(frontmatter).toBe("---\ndone-task: true\n---\n");
		expect(body).toBe("# Title\n- [x] task\n");
		expect(frontmatter + body).toBe(c);
	});

	it("does not treat unterminated frontmatter as frontmatter", () => {
		const c = md("---", "done-task: true", "# Title");
		const { frontmatter, body } = splitFrontmatter(c);
		expect(frontmatter).toBe("");
		expect(body).toBe(c);
	});
});

describe("hasDoneTaskFlag", () => {
	it("detects boolean true", () => {
		expect(hasDoneTaskFlag("---\ndone-task: true\n---\n")).toBe(true);
	});
	it("detects quoted true", () => {
		expect(hasDoneTaskFlag('---\ndone-task: "true"\n---\n')).toBe(true);
	});
	it("rejects false", () => {
		expect(hasDoneTaskFlag("---\ndone-task: false\n---\n")).toBe(false);
	});
	it("rejects absent", () => {
		expect(hasDoneTaskFlag("---\nother: 1\n---\n")).toBe(false);
	});
});

describe("moveDoneTasks — S1 happy path", () => {
	it("moves a single completed root task, preserving the H1 heading path", () => {
		const input = md(
			"---",
			"done-task: true",
			"---",
			"# Today",
			"",
			"- [ ] pending",
			"- [x] finished",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.movedBlockCount).toBe(1);
		expect(result.content).toBe(
			md(
				"---",
				"done-task: true",
				"---",
				"# Today",
				"",
				"- [ ] pending",
				"",
				"## Done",
				"",
				"# Today",
				"- [x] finished",
			),
		);
	});
});

describe("moveDoneTasks — S2 no-op when nothing done", () => {
	it("returns unchanged content", () => {
		const input = md("- [ ] a", "- [ ] b");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(false);
		expect(result.content).toBe(input);
		expect(result.movedBlockCount).toBe(0);
	});
});

describe("moveDoneTasks — S3 nested with one undone child", () => {
	it("does not move a root whose child is unchecked", () => {
		const input = md("- [x] parent", "  - [ ] child");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(false);
		expect(result.content).toBe(input);
	});

	it("does not move a root whose grand-child is unchecked", () => {
		const input = md(
			"- [x] parent",
			"  - [x] child",
			"    - [ ] grandchild",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(false);
	});
});

describe("moveDoneTasks — S4 nested with all descendants done", () => {
	it("moves the entire nested block at any depth", () => {
		const input = md(
			"- [x] parent",
			"  - [x] child1",
			"    - [x] grandchild",
			"  - [x] child2",
			"- [ ] other",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] other",
				"",
				"## Done",
				"",
				"- [x] parent",
				"  - [x] child1",
				"    - [x] grandchild",
				"  - [x] child2",
			),
		);
	});
});

describe("moveDoneTasks — S5 existing ## Done section", () => {
	it("prepends new done blocks to the top of the existing headless group", () => {
		const input = md(
			"- [ ] pending",
			"- [x] new-done",
			"",
			"## Done",
			"",
			"- [x] older-done",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] pending",
				"",
				"## Done",
				"",
				"- [x] new-done",
				"- [x] older-done",
			),
		);
	});
});

describe("moveDoneTasks — S6 no ## Done section exists", () => {
	it("creates the heading at the end of the file", () => {
		const input = md("- [x] a");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(md("## Done", "", "- [x] a"));
	});
});

describe("moveDoneTasks — S7 preserves Obsidian Tasks done-date", () => {
	it("keeps the ✅ YYYY-MM-DD suffix intact", () => {
		const input = md("- [x] shipped it ✅ 2026-07-06");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toContain("- [x] shipped it ✅ 2026-07-06");
	});
});

describe("moveDoneTasks — S8 recurring tasks", () => {
	it("moves only the completed instance and leaves the new open occurrence in place", () => {
		// Tasks writes the new open occurrence ABOVE the completed line by default.
		const input = md(
			"- [ ] weekly review 🔁 every week",
			"- [x] weekly review 🔁 every week ✅ 2026-07-06",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] weekly review 🔁 every week",
				"",
				"## Done",
				"",
				"- [x] weekly review 🔁 every week ✅ 2026-07-06",
			),
		);
	});
});

describe("moveDoneTasks — S9 idempotent", () => {
	it("running the mover twice yields the same content", () => {
		const input = md(
			"- [ ] pending",
			"- [x] done ✅ 2026-07-06",
			"",
			"## Done",
			"",
			"- [x] older",
		);
		const first = moveDoneTasks(input);
		const second = moveDoneTasks(first.content);
		expect(second.changed).toBe(false);
		expect(second.content).toBe(first.content);
	});
});

describe("moveDoneTasks — S10 tab indentation", () => {
	it("treats a tab as one indent level", () => {
		const input = "- [x] parent\n\t- [x] child\n";
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe("## Done\n\n- [x] parent\n\t- [x] child\n");
	});
});

describe("moveDoneTasks — S11 [X] capital status", () => {
	it("treats capital X as done", () => {
		const input = md("- [X] cap");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toContain("- [X] cap");
	});
});

describe("moveDoneTasks — S12 task under a non-task bullet parent", () => {
	it("treats a task nested under a plain list item as a root task", () => {
		// `- Project X` is a plain list item, not a task. The `[x]` beneath it
		// should be considered a root task in its own right.
		const input = md(
			"- Project X",
			"  - [x] shipped",
			"- [ ] other",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- Project X",
				"- [ ] other",
				"",
				"## Done",
				"",
				"  - [x] shipped",
			),
		);
	});
});

describe("moveDoneTasks — S13 multiple done blocks in one pass", () => {
	it("moves them all in original order", () => {
		const input = md(
			"- [x] a",
			"- [ ] b",
			"- [x] c",
			"- [x] d",
			"  - [x] d1",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.movedBlockCount).toBe(3);
		expect(result.content).toBe(
			md(
				"- [ ] b",
				"",
				"## Done",
				"",
				"- [x] a",
				"- [x] c",
				"- [x] d",
				"  - [x] d1",
			),
		);
	});
});

describe("moveDoneTasks — content under ## Done is never re-scanned", () => {
	it("done tasks already under ## Done are left in place", () => {
		const input = md("## Done", "", "- [x] already-here");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(false);
		expect(result.content).toBe(input);
	});
});

describe("moveDoneTasks — blank lines inside a block are preserved", () => {
	it("keeps blank lines that sit between deeper-indented children", () => {
		const input = md(
			"- [x] parent",
			"  - [x] child a",
			"",
			"  - [x] child b",
			"- [ ] other",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] other",
				"",
				"## Done",
				"",
				"- [x] parent",
				"  - [x] child a",
				"",
				"  - [x] child b",
			),
		);
	});
});

describe("moveDoneTasks — non-standard status inside block is not treated as done", () => {
	it("skips a block that contains a task with `[/]` status", () => {
		const input = md("- [x] parent", "  - [/] in-progress child");
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(false);
	});
});

describe("moveDoneTasks — H1 heading path (user's example, first move)", () => {
	it("moves a task under ## Dailies with the ## Dailies heading duplicated", () => {
		const input = md(
			"- [ ] Foo",
			"- [ ] Bar",
			"",
			"## Dailies",
			"- [x] Baz",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] Foo",
				"- [ ] Bar",
				"",
				"## Dailies",
				"",
				"## Done",
				"",
				"## Dailies",
				"- [x] Baz",
			),
		);
	});
});

describe("moveDoneTasks — headless + heading-path in the same move", () => {
	it("puts headless tasks directly under ## Done and heading-path tasks under their duplicated heading", () => {
		const input = md(
			"- [x] headless done",
			"- [ ] pending",
			"",
			"## Dailies",
			"- [x] under-dailies",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] pending",
				"",
				"## Dailies",
				"",
				"## Done",
				"",
				"- [x] headless done",
				"",
				"## Dailies",
				"- [x] under-dailies",
			),
		);
	});
});

describe("moveDoneTasks — user's example, second move (following the first)", () => {
	it("adds a fresh headless task above the pre-existing ## Dailies group under Done", () => {
		const input = md(
			"- [ ] Foo",
			"- [x] Bar",
			"",
			"## Dailies",
			"",
			"## Done",
			"",
			"## Dailies",
			"- [x] Baz",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"- [ ] Foo",
				"",
				"## Dailies",
				"",
				"## Done",
				"",
				"- [x] Bar",
				"",
				"## Dailies",
				"- [x] Baz",
			),
		);
	});
});

describe("moveDoneTasks — deeply-nested heading path", () => {
	it("preserves the full H1 > H2 > H3 chain", () => {
		const input = md(
			"# Journal",
			"",
			"## Dailies",
			"",
			"### Morning",
			"- [x] meditate",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"# Journal",
				"",
				"## Dailies",
				"",
				"### Morning",
				"",
				"## Done",
				"",
				"# Journal",
				"## Dailies",
				"### Morning",
				"- [x] meditate",
			),
		);
	});
});

describe("moveDoneTasks — multiple tasks under the same heading are grouped", () => {
	it("emits a single duplicated heading with both tasks (file order preserved)", () => {
		const input = md(
			"## Dailies",
			"- [x] first",
			"- [ ] middle",
			"- [x] last",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"## Dailies",
				"- [ ] middle",
				"",
				"## Done",
				"",
				"## Dailies",
				"- [x] first",
				"- [x] last",
			),
		);
	});
});

describe("moveDoneTasks — matching pre-existing group in the moved area is appended to", () => {
	it("prepends new dailies task inside the existing ## Dailies group under Done", () => {
		const input = md(
			"## Dailies",
			"- [x] newly-done",
			"",
			"## Done",
			"",
			"## Dailies",
			"- [x] previously-done",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(true);
		expect(result.content).toBe(
			md(
				"## Dailies",
				"",
				"## Done",
				"",
				"## Dailies",
				"- [x] newly-done",
				"- [x] previously-done",
			),
		);
	});
});

describe("moveDoneTasks — ## Done heading is skipped in the ancestry", () => {
	it("never duplicates the ## Done marker even when it appears as an ancestor", () => {
		const input = md(
			"# Log",
			"",
			"## Dailies",
			"- [x] done-under-dailies",
		);
		const result = moveDoneTasks(input);
		expect(result.content).toContain("# Log");
		expect(result.content).toContain("## Dailies");
	});
});

describe("moveDoneTasks — idempotency with heading paths", () => {
	it("running twice with heading paths produces the same content on the second run", () => {
		const input = md(
			"# Journal",
			"",
			"## Dailies",
			"- [x] a",
			"- [x] b",
			"- [ ] c",
		);
		const first = moveDoneTasks(input);
		const second = moveDoneTasks(first.content);
		expect(second.changed).toBe(false);
		expect(second.content).toBe(first.content);
	});
});

describe("moveDoneTasks — fenced code blocks are literal text", () => {
	it("never moves a task line that lives inside a ``` code block", () => {
		const input = md(
			"# Notes",
			"",
			"```md",
			"# not a heading",
			"- [x] example in code",
			"```",
			"",
			"- [ ] real",
		);
		const result = moveDoneTasks(input);
		expect(result.changed).toBe(false);
		expect(result.content).toBe(input);
	});

	it("never moves a task line inside a ~~~ code block", () => {
		const input = md("~~~", "- [x] example", "~~~");
		expect(moveDoneTasks(input).changed).toBe(false);
	});

	it("does not use a `#` line inside a code block as heading context", () => {
		const input = md(
			"# Real",
			"",
			"```bash",
			"# a shell comment",
			"```",
			"",
			"- [x] done",
		);
		const result = moveDoneTasks(input);
		expect(result.content).toBe(
			md("# Real", "", "```bash", "# a shell comment", "```", "", "## Done", "", "# Real", "- [x] done"),
		);
	});

	it("ignores an unchecked task inside a code block nested under a done task", () => {
		const input = md(
			"- [x] write docs",
			"    ```md",
			"    - [ ] sample checkbox",
			"    ```",
		);
		const result = moveDoneTasks(input);
		expect(result.movedBlockCount).toBe(1);
		expect(result.content).toBe(
			md("## Done", "", "- [x] write docs", "    ```md", "    - [ ] sample checkbox", "    ```"),
		);
	});

	it("does not treat a `## Done` line inside a code block as the archive marker", () => {
		const input = md("```", "## Done", "```", "", "- [x] task");
		const result = moveDoneTasks(input);
		expect(result.content).toBe(md("```", "## Done", "```", "", "## Done", "", "- [x] task"));
	});

	it("keeps tasks after an unrelated fence closes eligible", () => {
		const input = md("````", "```", "- [x] still code", "````", "- [x] real");
		const result = moveDoneTasks(input);
		expect(result.movedBlockCount).toBe(1);
		expect(result.content).toContain("- [x] still code\n````\n");
	});
});

describe("moveDoneTasks — CRLF line endings", () => {
	it("keeps CRLF endings and heading context for CRLF files", () => {
		const input = "---\r\ndone-task: true\r\n---\r\n# Journal\r\n\r\n- [ ] a\r\n- [x] b\r\n";
		const result = moveDoneTasks(input);
		expect(result.content).toBe(
			"---\r\ndone-task: true\r\n---\r\n# Journal\r\n\r\n- [ ] a\r\n\r\n## Done\r\n\r\n# Journal\r\n- [x] b\r\n",
		);
		expect(moveDoneTasks(result.content).changed).toBe(false);
	});
});

describe("moveDoneTasks — archive heading option", () => {
	it("uses a custom ATX heading and stays idempotent", () => {
		const first = moveDoneTasks(md("- [x] a", "- [ ] b"), { doneHeading: "### Archive" });
		expect(first.content).toBe(md("- [ ] b", "", "### Archive", "", "- [x] a"));
		expect(moveDoneTasks(first.content, { doneHeading: "### Archive" }).changed).toBe(false);
	});

	it("falls back to ## Done for a heading without `#` instead of duplicating it each run", () => {
		const first = moveDoneTasks(md("- [x] a"), { doneHeading: "Done" });
		expect(first.content).toBe(md("## Done", "", "- [x] a"));
		const second = moveDoneTasks(first.content + "- [x] b\n", { doneHeading: "Done" });
		expect(second.content.match(/^## Done$/gm)).toHaveLength(1);
	});
});

describe("moveDoneTasks — second move under a nested heading path", () => {
	it("does not leave an empty parent heading behind in the archive", () => {
		const start = md("# Week 49", "", "## Work", "", "- [ ] b", "- [x] a");
		const first = moveDoneTasks(start);
		expect(first.content).toBe(
			md("# Week 49", "", "## Work", "", "- [ ] b", "", "## Done", "", "# Week 49", "## Work", "- [x] a"),
		);
		const second = moveDoneTasks(first.content.replace("- [ ] b", "- [x] b"));
		expect(second.content).toBe(
			md("# Week 49", "", "## Work", "", "## Done", "", "# Week 49", "## Work", "- [x] b", "- [x] a"),
		);
		expect(moveDoneTasks(second.content).changed).toBe(false);
	});

	it("keeps a parent group that has its own tasks", () => {
		const input = md(
			"# Week 49",
			"- [x] top",
			"## Work",
			"- [x] nested",
		);
		const once = moveDoneTasks(input);
		const twice = moveDoneTasks(once.content.replace("## Done", "- [x] new\n\n## Done"));
		expect(twice.content).toBe(
			md("# Week 49", "## Work", "", "## Done", "", "# Week 49", "- [x] top", "", "# Week 49", "## Work", "- [x] new", "- [x] nested"),
		);
	});

	it("keeps a user-written empty heading in the archive that is not a prefix of another group", () => {
		const input = md("- [x] a", "", "## Done", "", "### Notes");
		expect(moveDoneTasks(input).content).toContain("### Notes");
	});
});

describe("moveDoneTasks — sub-task mode", () => {
	const each = { subtasks: "individually" as const };
	const partial = md(
		"# Week",
		"- [ ] parent",
		"  - [x] sub 1",
		"  - [ ] sub 2",
		"  - [ ] sub 3",
	);

	it("leaves a partly done tree alone by default", () => {
		expect(moveDoneTasks(partial).changed).toBe(false);
		expect(moveDoneTasks(partial, { subtasks: "whole-tree" }).changed).toBe(false);
	});

	it("moves a finished sub-task under an open copy of its parent", () => {
		const r = moveDoneTasks(partial, each);
		expect(r.movedBlockCount).toBe(1);
		expect(r.content).toBe(
			md(
				"# Week",
				"- [ ] parent",
				"  - [ ] sub 2",
				"  - [ ] sub 3",
				"",
				"## Done",
				"",
				"# Week",
				"- [ ] parent",
				"  - [x] sub 1",
			),
		);
		expect(moveDoneTasks(r.content, each).changed).toBe(false);
	});

	it("merges later sub-tasks into the same parent copy, then ticks it", () => {
		let c = moveDoneTasks(partial, each).content;
		c = moveDoneTasks(c.replace("[ ] sub 3", "[x] sub 3"), each).content;
		c = moveDoneTasks(c.replace("[ ] sub 2", "[x] sub 2"), each).content;
		expect(c).toBe(
			md(
				"# Week",
				"- [ ] parent",
				"",
				"## Done",
				"",
				"# Week",
				"- [ ] parent",
				"  - [x] sub 1",
				"  - [x] sub 3",
				"  - [x] sub 2",
			),
		);
		c = moveDoneTasks(c.replace("- [ ] parent\n\n", "- [x] parent ✅ 2026-12-09\n\n"), each)
			.content;
		expect(c).toBe(
			md(
				"# Week",
				"",
				"## Done",
				"",
				"# Week",
				"- [x] parent ✅ 2026-12-09",
				"  - [x] sub 1",
				"  - [x] sub 3",
				"  - [x] sub 2",
			),
		);
	});

	it("moves several finished sub-tasks of one parent under a single copy", () => {
		const r = moveDoneTasks(
			md("- [ ] parent", "  - [x] a", "  - [ ] b", "  - [x] c", "    - [x] c1"),
			each,
		);
		expect(r.movedBlockCount).toBe(2);
		expect(r.content).toBe(
			md(
				"- [ ] parent",
				"  - [ ] b",
				"",
				"## Done",
				"",
				"- [ ] parent",
				"  - [x] a",
				"  - [x] c",
				"    - [x] c1",
			),
		);
	});

	it("only moves a sub-task once its own sub-tasks are all done", () => {
		const r = moveDoneTasks(
			md("- [ ] parent", "  - [x] a", "    - [x] a1", "    - [ ] a2"),
			each,
		);
		expect(r.content).toBe(
			md(
				"- [ ] parent",
				"  - [x] a",
				"    - [ ] a2",
				"",
				"## Done",
				"",
				"- [ ] parent",
				"  - [x] a",
				"    - [x] a1",
			),
		);
		const r2 = moveDoneTasks(r.content.replace("[ ] a2", "[x] a2"), each);
		expect(r2.content).toBe(
			md(
				"- [ ] parent",
				"",
				"## Done",
				"",
				"- [ ] parent",
				"  - [x] a",
				"    - [x] a1",
				"    - [x] a2",
			),
		);
	});

	it("copies plain list items between the parent and the finished sub-task", () => {
		const r = moveDoneTasks(
			md("- [ ] parent", "  - notes", "    - [x] a", "    - [ ] b"),
			each,
		);
		expect(r.content).toBe(
			md(
				"- [ ] parent",
				"  - notes",
				"    - [ ] b",
				"",
				"## Done",
				"",
				"- [ ] parent",
				"  - notes",
				"    - [x] a",
			),
		);
	});

	it("still moves fully done trees whole, and keeps separate recurring completions", () => {
		const input = md(
			"- [x] daily 🔁 every day ✅ 2026-12-09",
			"",
			"## Done",
			"",
			"- [x] daily 🔁 every day ✅ 2026-12-08",
		);
		expect(moveDoneTasks(input, each).content).toBe(
			md(
				"## Done",
				"",
				"- [x] daily 🔁 every day ✅ 2026-12-09",
				"- [x] daily 🔁 every day ✅ 2026-12-08",
			),
		);
	});

	it("does not merge into an unrelated open task with different text", () => {
		const input = md(
			"- [ ] parent",
			"  - [x] a",
			"",
			"## Done",
			"",
			"- [ ] other parent",
			"  - [x] z",
		);
		expect(moveDoneTasks(input, each).content).toBe(
			md(
				"- [ ] parent",
				"",
				"## Done",
				"",
				"- [ ] parent",
				"  - [x] a",
				"- [ ] other parent",
				"  - [x] z",
			),
		);
	});

	it("ignores finished sub-tasks inside a code block", () => {
		const input = md("- [ ] parent", "  ```", "  - [x] not a task", "  ```");
		expect(moveDoneTasks(input, each).changed).toBe(false);
	});
});
