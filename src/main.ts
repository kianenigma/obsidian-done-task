import {
	debounce,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TAbstractFile,
	TFile,
	type App,
	type CachedMetadata,
	type Debouncer,
} from "obsidian";

import { DEFAULT_DONE_HEADING, moveDoneTasks } from "./mover";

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
	/** Show a transient Notice after tasks are moved. */
	showNotice: boolean;
}

export const DEFAULT_SETTINGS: DoneTaskSettings = {
	optInKey: "done-task",
	autoProcess: true,
	debounceMs: 800,
	doneHeading: DEFAULT_DONE_HEADING,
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
				const result = moveDoneTasks(data, {
					doneHeading: this.settings.doneHeading,
				});
				movedCount = result.movedBlockCount;
				return result.changed ? result.content : data;
			});

			if (movedCount > 0) {
				this.markSelfWrite(file.path);
				if (this.settings.showNotice) {
					new Notice(
						`Done Task: moved ${movedCount} completed task${movedCount > 1 ? "s" : ""} under ${this.settings.doneHeading}`,
					);
				}
			}
		} catch (err) {
			console.error("[done-task] failed to process", file.path, err);
			new Notice(`Done Task: failed to process ${file.path} (see console)`);
		}
	}

	private async dryRunActiveFile(file: TFile): Promise<void> {
		try {
			const original = await this.app.vault.read(file);
			const result = moveDoneTasks(original, {
				doneHeading: this.settings.doneHeading,
			});
			const dryPath = this.dryRunPathFor(file);

			const existing = this.app.vault.getAbstractFileByPath(dryPath);
			if (existing instanceof TFile) {
				await this.app.vault.modify(existing, result.content);
			} else {
				await this.app.vault.create(dryPath, result.content);
			}

			const dryFile = this.app.vault.getAbstractFileByPath(dryPath);
			if (dryFile instanceof TFile) {
				await this.app.workspace.getLeaf(true).openFile(dryFile);
			}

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

	private dryRunPathFor(file: TFile): string {
		const parent = file.parent?.path ?? "";
		const stem = file.basename;
		const name = `${stem}_dryrun.md`;
		return parent && parent !== "/" ? `${parent}/${name}` : name;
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
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<DoneTaskSettings> | null,
		);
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

class DoneTaskSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: DoneTaskPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Opt-in frontmatter key")
			.setDesc(
				"A note is processed only when its frontmatter sets this key to true.",
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.optInKey)
					.setValue(this.plugin.settings.optInKey)
					.onChange(async (value) => {
						this.plugin.settings.optInKey =
							value.trim() || DEFAULT_SETTINGS.optInKey;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Archive heading")
			.setDesc(
				"Completed tasks are collected under this heading (e.g. \"## Done\", \"### Archive\").",
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.doneHeading)
					.setValue(this.plugin.settings.doneHeading)
					.onChange(async (value) => {
						this.plugin.settings.doneHeading =
							value.trim() || DEFAULT_SETTINGS.doneHeading;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Process automatically on edit")
			.setDesc(
				"When on, done tasks move as you edit. When off, use the \"Move done tasks in active file\" command.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoProcess)
					.onChange(async (value) => {
						this.plugin.settings.autoProcess = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Debounce delay (ms)")
			.setDesc(
				"How long to wait after an edit settles before moving tasks. Gives the Tasks plugin time to stamp its done-date.",
			)
			.addText((text) =>
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.debounceMs))
					.setValue(String(this.plugin.settings.debounceMs))
					.onChange(async (value) => {
						const parsed = Number.parseInt(value, 10);
						this.plugin.settings.debounceMs =
							Number.isFinite(parsed) && parsed >= 0
								? parsed
								: DEFAULT_SETTINGS.debounceMs;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Show notice when tasks move")
			.setDesc(
				"Display a brief notification each time completed tasks are archived.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showNotice)
					.onChange(async (value) => {
						this.plugin.settings.showNotice = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
