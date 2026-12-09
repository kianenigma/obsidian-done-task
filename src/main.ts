import {
	debounce,
	MarkdownView,
	normalizePath,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TAbstractFile,
	TFile,
	type App,
	type CachedMetadata,
	type Debouncer,
	type SettingDefinitionItem,
} from "obsidian";

import {
	DEFAULT_DONE_HEADING,
	DEFAULT_SUBTASK_MODE,
	moveDoneTasks,
	type SubtaskMode,
} from "./mover";
import { isValidDoneHeading } from "./parser";

/**
 * User-configurable settings. Every default here reproduces the plugin's
 * original hard-coded behavior, so upgrading without touching settings is a
 * no-op.
 */
export interface DoneTaskSettings {
	/** Frontmatter key that opts a note in (value must be `true`). */
	optInKey: string;
	/** Whether to process files automatically as they are edited. */
	autoProcess: boolean;
	/**
	 * Debounce delay (ms) before running the mover on a modified file. Gives the
	 * Obsidian Tasks plugin time to append its `✅ YYYY-MM-DD` done-date after a
	 * checkbox toggle. 800 ms sits comfortably above Tasks' sub-100 ms toggle
	 * latency while staying invisible to the user.
	 */
	debounceMs: number;
	/** The archive heading completed tasks are collected under. */
	doneHeading: string;
	/** Whether finished sub-tasks wait for their whole tree, or move on their own. */
	subtasks: SubtaskMode;
	/** Show a transient Notice after tasks are moved. */
	showNotice: boolean;
}

export const DEFAULT_SETTINGS: DoneTaskSettings = {
	optInKey: "done-task",
	autoProcess: true,
	debounceMs: 800,
	doneHeading: DEFAULT_DONE_HEADING,
	subtasks: DEFAULT_SUBTASK_MODE,
	showNotice: false,
};

export default class DoneTaskPlugin extends Plugin {
	settings: DoneTaskSettings = { ...DEFAULT_SETTINGS };

	/** Per-file debouncer so rapid edits collapse into a single processing pass. */
	private readonly debouncers = new Map<string, Debouncer<[TFile], void>>();
	/**
	 * Paths we recently wrote to ourselves. Used to short-circuit our own
	 * `modify` echoes and prevent feedback loops. Entries auto-expire after
	 * DEBOUNCE_MS * 4 so a genuine user edit right after our write is not lost.
	 */
	private readonly selfWrites = new Map<string, number>();

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerEvent(
			this.app.vault.on("modify", (file) => this.onVaultModify(file)),
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => this.onMetadataChanged(file)),
		);

		this.addSettingTab(new DoneTaskSettingTab(this.app, this));

		this.addCommand({
			id: "move-done-tasks-in-active-file",
			name: "Move done tasks in active file",
			checkCallback: (checking: boolean) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) void this.processFile(file, { force: true });
				return true;
			},
		});

		this.addCommand({
			id: "move-done-tasks-in-active-file-dry-run",
			name: "Move done tasks in active file (dry-run)",
			checkCallback: (checking: boolean) => {
				const file = this.activeMarkdownFile();
				if (!file) return false;
				if (!checking) void this.dryRunActiveFile(file);
				return true;
			},
		});
	}

	private activeMarkdownFile(): TFile | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		return view?.file ?? null;
	}

	onunload(): void {
		for (const d of this.debouncers.values()) d.cancel();
		this.debouncers.clear();
		this.selfWrites.clear();
	}

	// ---------------------------------------------------------------- events --

	private onVaultModify(file: TAbstractFile): void {
		if (!this.settings.autoProcess) return;
		if (!(file instanceof TFile)) return;
		if (file.extension !== "md") return;
		if (this.wasRecentSelfWrite(file.path)) return;
		this.scheduleProcess(file);
	}

	private onMetadataChanged(file: TFile): void {
		if (!this.settings.autoProcess) return;
		if (file.extension !== "md") return;
		if (this.wasRecentSelfWrite(file.path)) return;
		// The metadata cache is fresh here — if the file just gained (or lost)
		// the opt-in flag we want to react promptly. Still debounce to coalesce
		// with any concurrent Tasks-plugin writes.
		this.scheduleProcess(file);
	}

	// ------------------------------------------------------------ scheduling --

	private scheduleProcess(file: TFile): void {
		let d = this.debouncers.get(file.path);
		if (!d) {
			d = debounce(
				(f: TFile) => {
					void this.processFile(f);
				},
				this.settings.debounceMs,
				false, // don't fire on leading edge; wait for the burst to settle
			);
			this.debouncers.set(file.path, d);
		}
		d(file);
	}

	// -------------------------------------------------------------- processing

	private async processFile(
		file: TFile,
		opts: { force?: boolean } = {},
	): Promise<void> {
		try {
			// Re-read metadata via cache (it's kept fresh by Obsidian).
			const cache = this.app.metadataCache.getFileCache(file);
			if (!opts.force && !this.hasOptInFlag(cache)) return;

			let movedCount = 0;
			await this.app.vault.process(file, (data) => {
				const result = moveDoneTasks(data, this.moveOptions());
				movedCount = result.movedBlockCount;
				return result.changed ? result.content : data;
			});

			if (movedCount > 0) {
				this.markSelfWrite(file.path);
				if (this.settings.showNotice || opts.force) {
					new Notice(
						`Done Task: moved ${movedCount} completed task${movedCount > 1 ? "s" : ""} under ${this.settings.doneHeading}`,
					);
				}
			} else if (opts.force) {
				new Notice("Done Task: no completed tasks to move");
			}
		} catch (err) {
			console.error("[done-task] failed to process", file.path, err);
			new Notice(`Done Task: failed to process ${file.path} (see console)`);
		}
	}

	private async dryRunActiveFile(file: TFile): Promise<void> {
		try {
			const original = await this.app.vault.read(file);
			const result = moveDoneTasks(original, this.moveOptions());
			const dryPath = this.dryRunPathFor(file);

			const existing = this.app.vault.getAbstractFileByPath(dryPath);
			let dryFile: TFile;
			if (existing instanceof TFile) {
				await this.app.vault.process(existing, () => result.content);
				dryFile = existing;
			} else {
				dryFile = await this.app.vault.create(dryPath, result.content);
			}
			await this.app.workspace.getLeaf("tab").openFile(dryFile);

			if (result.changed) {
				new Notice(
					`Done Task dry-run: ${result.movedBlockCount} block${result.movedBlockCount === 1 ? "" : "s"} would move (see ${dryPath})`,
				);
			} else {
				new Notice(`Done Task dry-run: no changes needed (see ${dryPath})`);
			}
		} catch (err) {
			console.error("[done-task] dry-run failed", file.path, err);
			new Notice(`Done Task dry-run failed for ${file.path} (see console)`);
		}
	}

	private moveOptions(): { doneHeading: string; subtasks: SubtaskMode } {
		return {
			doneHeading: this.settings.doneHeading,
			subtasks: this.settings.subtasks,
		};
	}

	private dryRunPathFor(file: TFile): string {
		const parent = file.parent?.path ?? "";
		const name = `${file.basename}_dryrun.md`;
		return normalizePath(parent && parent !== "/" ? `${parent}/${name}` : name);
	}

	private hasOptInFlag(cache: CachedMetadata | null): boolean {
		if (!cache?.frontmatter) return false;
		const raw = (cache.frontmatter as Record<string, unknown>)[
			this.settings.optInKey
		];
		if (raw === true) return true;
		if (typeof raw === "string" && raw.toLowerCase() === "true") return true;
		return false;
	}

	// ------------------------------------------------------------- settings io

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<DoneTaskSettings> | null;
		const merged: DoneTaskSettings = Object.assign({}, DEFAULT_SETTINGS, stored);
		for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof DoneTaskSettings)[]) {
			this.applySetting(key, merged[key]);
		}
	}

	/**
	 * Validate and store one setting value. Invalid input falls back to the
	 * default, so a bad value in `data.json` or the settings UI can never break
	 * processing.
	 */
	applySetting(key: keyof DoneTaskSettings, value: unknown): void {
		const s = this.settings;
		switch (key) {
			case "optInKey":
				s.optInKey =
					typeof value === "string" && value.trim()
						? value.trim()
						: DEFAULT_SETTINGS.optInKey;
				break;
			case "doneHeading":
				s.doneHeading =
					typeof value === "string" && isValidDoneHeading(value)
						? value.trim()
						: DEFAULT_SETTINGS.doneHeading;
				break;
			case "subtasks":
				s.subtasks =
					typeof value === "string" && value in SUBTASK_OPTIONS
						? (value as SubtaskMode)
						: DEFAULT_SETTINGS.subtasks;
				break;
			case "debounceMs": {
				const n = typeof value === "number" ? value : Number(value);
				s.debounceMs =
					Number.isFinite(n) && n >= 0 ? Math.round(n) : DEFAULT_SETTINGS.debounceMs;
				break;
			}
			case "autoProcess":
			case "showNotice":
				s[key] = typeof value === "boolean" ? value : DEFAULT_SETTINGS[key];
				break;
		}
	}

	async updateSetting(key: keyof DoneTaskSettings, value: unknown): Promise<void> {
		this.applySetting(key, value);
		await this.saveSettings();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		// Debouncers capture the delay at creation time — drop them so the next
		// edit rebuilds them with the current `debounceMs`.
		for (const d of this.debouncers.values()) d.cancel();
		this.debouncers.clear();
	}

	// -------------------------------------------------------- loop protection

	private markSelfWrite(path: string): void {
		this.selfWrites.set(path, Date.now());
	}

	private wasRecentSelfWrite(path: string): boolean {
		const ts = this.selfWrites.get(path);
		if (ts === undefined) return false;
		const age = Date.now() - ts;
		if (age > this.settings.debounceMs * 4) {
			this.selfWrites.delete(path);
			return false;
		}
		return true;
	}
}

/** Dropdown labels for the sub-task setting, keyed by stored value. */
const SUBTASK_OPTIONS: Record<SubtaskMode, string> = {
	"whole-tree": "Wait, then move the whole tree (default)",
	individually: "Move each finished sub-task right away",
};

/**
 * Description for the sub-task setting: a tiny example and what each choice
 * does to it, so the difference is clear without reading the docs.
 */
function subtaskDescription(): DocumentFragment {
	return createFragment((f) => {
		f.appendText("What happens when only some sub-tasks of a task are ticked, for example:");
		f.createEl("pre", {
			text: "- [ ] Plan trip\n    - [x] Book flights\n    - [ ] Book hotel",
		});
		const list = f.createEl("ul");
		const item = (label: string, text: string) => {
			const li = list.createEl("li");
			li.createEl("strong", { text: label });
			li.appendText(text);
		};
		item(
			"Wait, then move the whole tree: ",
			'nothing moves yet. Once "Plan trip" and all its sub-tasks are ticked, they move together.',
		);
		item(
			"Move each finished sub-task right away: ",
			'"Book flights" moves now. "Plan trip" stays in place with "Book hotel" under it, and an unticked copy of "Plan trip" is put above "Book flights" in the archive. Sub-tasks finished later join that same copy, and when "Plan trip" itself is ticked, the copy is ticked too.',
		);
	});
}

const SETTING_TEXT = {
	optInKey: {
		name: "Opt-in frontmatter key",
		desc: "A note is processed only when its frontmatter sets this key to true.",
	},
	doneHeading: {
		name: "Archive heading",
		desc: 'Completed tasks are collected under this heading, for example "## Done" or "### Archive".',
	},
	subtasks: {
		name: "Partly finished tasks",
		desc: "What happens when only some sub-tasks of a task are ticked.",
	},
	autoProcess: {
		name: "Process automatically on edit",
		desc: 'When on, done tasks move as you edit. When off, use the "Move done tasks in active file" command.',
	},
	debounceMs: {
		name: "Debounce delay (ms)",
		desc: "How long to wait after an edit settles before moving tasks. Gives the Tasks plugin time to stamp its done-date.",
	},
	showNotice: {
		name: "Show notice when tasks move",
		desc: "Display a brief notification each time completed tasks are archived automatically.",
	},
} satisfies Record<keyof DoneTaskSettings, { name: string; desc: string }>;

class DoneTaskSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: DoneTaskPlugin,
	) {
		super(app, plugin);
	}

	/** Declarative settings (Obsidian 1.13+): rendered by the app and searchable. */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				...SETTING_TEXT.optInKey,
				control: {
					type: "text",
					key: "optInKey",
					placeholder: DEFAULT_SETTINGS.optInKey,
					validate: (v: string) => (v.trim() ? undefined : "Enter a frontmatter key."),
				},
			},
			{
				...SETTING_TEXT.doneHeading,
				control: {
					type: "text",
					key: "doneHeading",
					placeholder: DEFAULT_SETTINGS.doneHeading,
					validate: (v: string) =>
						isValidDoneHeading(v)
							? undefined
							: 'Use a Markdown heading starting with 1-6 "#", for example "## Done".',
				},
			},
			{
				name: SETTING_TEXT.subtasks.name,
				desc: subtaskDescription(),
				aliases: ["sub-tasks", "subtasks", "nested tasks", "parent task"],
				control: {
					type: "dropdown",
					key: "subtasks",
					options: SUBTASK_OPTIONS,
				},
			},
			{
				...SETTING_TEXT.autoProcess,
				control: { type: "toggle", key: "autoProcess" },
			},
			{
				...SETTING_TEXT.debounceMs,
				control: {
					type: "number",
					key: "debounceMs",
					placeholder: String(DEFAULT_SETTINGS.debounceMs),
					min: 0,
					step: 50,
					validate: (v: number) =>
						Number.isFinite(v) && v >= 0 ? undefined : "Enter 0 or a positive number.",
				},
			},
			{
				...SETTING_TEXT.showNotice,
				control: { type: "toggle", key: "showNotice" },
			},
		];
	}

	getControlValue(key: string): unknown {
		return this.plugin.settings[key as keyof DoneTaskSettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (!(key in DEFAULT_SETTINGS)) return;
		await this.plugin.updateSetting(key as keyof DoneTaskSettings, value);
	}

	/** Imperative fallback for Obsidian versions before 1.13. */
	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		const text = (key: "optInKey" | "doneHeading") =>
			new Setting(containerEl)
				.setName(SETTING_TEXT[key].name)
				.setDesc(SETTING_TEXT[key].desc)
				.addText((t) =>
					t
						.setPlaceholder(DEFAULT_SETTINGS[key])
						.setValue(this.plugin.settings[key])
						.onChange(async (value) => {
							await this.plugin.updateSetting(key, value);
						}),
				);
		const toggle = (key: "autoProcess" | "showNotice") =>
			new Setting(containerEl)
				.setName(SETTING_TEXT[key].name)
				.setDesc(SETTING_TEXT[key].desc)
				.addToggle((t) =>
					t.setValue(this.plugin.settings[key]).onChange(async (value) => {
						await this.plugin.updateSetting(key, value);
					}),
				);

		text("optInKey");
		text("doneHeading");
		new Setting(containerEl)
			.setName(SETTING_TEXT.subtasks.name)
			.setDesc(subtaskDescription())
			.addDropdown((d) =>
				d
					.addOptions(SUBTASK_OPTIONS)
					.setValue(this.plugin.settings.subtasks)
					.onChange(async (value) => {
						await this.plugin.updateSetting("subtasks", value);
					}),
			);
		toggle("autoProcess");
		new Setting(containerEl)
			.setName(SETTING_TEXT.debounceMs.name)
			.setDesc(SETTING_TEXT.debounceMs.desc)
			.addText((t) =>
				t
					.setPlaceholder(String(DEFAULT_SETTINGS.debounceMs))
					.setValue(String(this.plugin.settings.debounceMs))
					.onChange(async (value) => {
						await this.plugin.updateSetting("debounceMs", Number.parseInt(value, 10));
					}),
			);
		toggle("showNotice");
	}
}
