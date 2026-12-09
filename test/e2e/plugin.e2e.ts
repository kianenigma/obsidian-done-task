import { browser, expect } from "@wdio/globals";
import { describe, it, beforeEach } from "mocha";
import { obsidianPage } from "wdio-obsidian-service";

/**
 * End-to-end smoke test.
 *
 * Verifies the full plugin behavior against a real Obsidian binary: opt-in
 * detection via frontmatter, done-block detection, and the actual file write
 * that moves the block under `## Done`.
 *
 * The test uses `app.vault.modify` to simulate the user editing the file
 * (which is what checkbox toggles and the Tasks-plugin done-date writes
 * ultimately do). We assert on file content after the plugin's debounced
 * pass has run.
 */
describe("done-task plugin end-to-end", function () {
	beforeEach(async function () {
		// Reset the vault to its on-disk state so each test starts clean.
		await obsidianPage.resetVault("test-vault");
	});

	it("moves a completed root task under ## Done in an opted-in note", async function () {
		// Overwrite Daily.md with a minimal reproducer, then wait for the
		// plugin's 800 ms debounce + a small margin to elapse.
		const initial = [
			"---",
			"done-task: true",
			"---",
			"",
			"- [ ] a",
			"- [x] b \u2705 2026-07-06",
			"",
		].join("\n");

		await browser.executeObsidian(async ({ app }, path, body) => {
			const file = app.vault.getAbstractFileByPath(path);
			if (file && "extension" in file) {
				await app.vault.modify(file as any, body);
			} else {
				await app.vault.create(path, body);
			}
		}, "Daily.md", initial);

		await browser.pause(1500); // debounce (800ms) + margin

		const after = await browser.executeObsidian(async ({ app }, path) => {
			const file = app.vault.getAbstractFileByPath(path);
			if (!file || !("extension" in file)) return null;
			return await app.vault.read(file as any);
		}, "Daily.md");

		expect(after).toContain("## Done");
		expect(after).toContain("- [x] b \u2705 2026-07-06");
		// The pending task must remain above the ## Done heading.
		const doneIdx = (after ?? "").indexOf("## Done");
		const pendingIdx = (after ?? "").indexOf("- [ ] a");
		expect(pendingIdx).toBeGreaterThanOrEqual(0);
		expect(pendingIdx).toBeLessThan(doneIdx);
	});

	it("does not modify a note without the done-task frontmatter flag", async function () {
		const original = [
			"# Not Opted In",
			"",
			"- [ ] do this",
			"- [x] this is done but should stay put",
			"- [x] this too",
			"",
		].join("\n");

		await browser.executeObsidian(async ({ app }, path, body) => {
			const file = app.vault.getAbstractFileByPath(path);
			if (file && "extension" in file) {
				await app.vault.modify(file as any, body);
			}
		}, "Not Opted In.md", original);

		await browser.pause(1500);

		const after = await browser.executeObsidian(async ({ app }, path) => {
			const file = app.vault.getAbstractFileByPath(path);
			if (!file || !("extension" in file)) return null;
			return await app.vault.read(file as any);
		}, "Not Opted In.md");

		expect(after).toBe(original);
	});

	it("respects nested-task rule: parent with an unchecked child is left in place", async function () {
		const body = [
			"---",
			"done-task: true",
			"---",
			"",
			"- [x] parent",
			"  - [ ] child",
			"",
		].join("\n");

		await browser.executeObsidian(async ({ app }, path, content) => {
			const existing = app.vault.getAbstractFileByPath(path);
			if (existing && "extension" in existing) {
				await app.vault.modify(existing as any, content);
			} else {
				await app.vault.create(path, content);
			}
		}, "NestedUndone.md", body);

		await browser.pause(1500);

		const after = await browser.executeObsidian(async ({ app }, path) => {
			const file = app.vault.getAbstractFileByPath(path);
			if (!file || !("extension" in file)) return null;
			return await app.vault.read(file as any);
		}, "NestedUndone.md");

		expect(after).toBe(body);
	});

	it("runs the manual command on a note without the opt-in flag", async function () {
		const body = ["# Manual", "", "- [ ] keep", "- [x] archive me", ""].join("\n");

		const after = await browser.executeObsidian(async ({ app }, path, content) => {
			const existing = app.vault.getAbstractFileByPath(path);
			const file =
				existing && "extension" in existing
					? existing
					: await app.vault.create(path, content);
			await app.vault.modify(file as any, content);
			await app.workspace.getLeaf(true).openFile(file as any);
			(app as any).commands.executeCommandById("done-task:move-done-tasks-in-active-file");
			await new Promise((r) => setTimeout(r, 500));
			return await app.vault.read(file as any);
		}, "Manual.md", body);

		expect(after).toBe(["# Manual", "", "- [ ] keep", "", "## Done", "", "# Manual", "- [x] archive me", ""].join("\n"));
	});

	it("moves a finished sub-task on its own when the sub-task setting asks for it", async function () {
		const body = [
			"---",
			"done-task: true",
			"---",
			"- [ ] parent",
			"  - [x] child done",
			"  - [ ] child open",
			"",
		].join("\n");

		await browser.executeObsidian(async ({ app }, path, content) => {
			await (app as any).plugins.plugins["done-task"].updateSetting("subtasks", "individually");
			const file = app.vault.getAbstractFileByPath(path);
			await app.vault.modify(file as any, content);
		}, "Daily.md", body);

		await browser.pause(1500);

		const after = await browser.executeObsidian(async ({ app }, path) => {
			await (app as any).plugins.plugins["done-task"].updateSetting("subtasks", "whole-tree");
			return await app.vault.read(app.vault.getAbstractFileByPath(path) as any);
		}, "Daily.md");

		expect(after).toBe(
			[
				"---",
				"done-task: true",
				"---",
				"- [ ] parent",
				"  - [ ] child open",
				"",
				"## Done",
				"",
				"- [ ] parent",
				"  - [x] child done",
				"",
			].join("\n"),
		);
	});

	it("renders the settings tab", async function () {
		const text = await browser.executeObsidian(async ({ app }) => {
			const setting = (app as any).setting;
			setting.open();
			setting.openTabById("done-task");
			await new Promise((r) => setTimeout(r, 300));
			const content = (setting.activeTab?.containerEl as HTMLElement | undefined)?.textContent ?? "";
			setting.close();
			return content;
		});

		for (const name of [
			"Opt-in frontmatter key",
			"Archive heading",
			"Partly finished tasks",
			"Process automatically on edit",
			"Debounce delay (ms)",
			"Show notice when tasks move",
		]) {
			expect(text).toContain(name);
		}
	});
});
