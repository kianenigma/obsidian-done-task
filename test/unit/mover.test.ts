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
	it("moves a single completed root task under a new ## Done heading at EOF", () => {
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
	it("prepends new done blocks to the top of the existing ## Done section", () => {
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
				"",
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
