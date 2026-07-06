import {
	debounce,
	MarkdownView,
	Notice,
	Plugin,
	TAbstractFile,
	TFile,
	type CachedMetadata,
	type Debouncer,
} from "obsidian";

import { moveDoneTasks } from "./mover";

/**
 * Frontmatter key that opts a note in. A note participates only when this key
 * is `true` (boolean YAML `true`, or the string `"true"`).
 */
const OPT_IN_KEY = "done-task";

/**
 * Debounce delay before running the mover on a modified file. This gives the
 * Obsidian Tasks plugin time to append its `✅ YYYY-MM-DD` done-date after the
 * user toggles a checkbox. 800 ms is comfortably above the sub-100 ms latency
 * observed in Tasks' own toggle path while staying invisible to the user.
 */
const DEBOUNCE_MS = 800;

export default class DoneTaskPlugin extends Plugin {
	/** Per-file debouncer so rapid edits collapse into a single processing pass. */
	private readonly debouncers = new Map<string, Debouncer<[TFile], void>>();
	/**
	 * Paths we recently wrote to ourselves. Used to short-circuit our own
	 * `modify` echoes and prevent feedback loops. Entries auto-expire after
	 * DEBOUNCE_MS * 4 so a genuine user edit right after our write is not lost.
	 */
	private readonly selfWrites = new Map<string, number>();

	async onload(): Promise<void> {
		this.registerEvent(
			this.app.vault.on("modify", (file) => this.onVaultModify(file)),
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => this.onMetadataChanged(file)),
		);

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
		if (!(file instanceof TFile)) return;
		if (file.extension !== "md") return;
		if (this.wasRecentSelfWrite(file.path)) return;
		this.scheduleProcess(file);
	}

	private onMetadataChanged(file: TFile): void {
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
				DEBOUNCE_MS,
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
				const result = moveDoneTasks(data);
				movedCount = result.movedBlockCount;
				return result.changed ? result.content : data;
			});

			if (movedCount > 0) {
				this.markSelfWrite(file.path);
				// Optional lightweight feedback — comment out to be fully silent.
				// new Notice(`Moved ${movedCount} completed task${movedCount > 1 ? "s" : ""} under ## Done`);
			}
		} catch (err) {
			console.error("[done-task] failed to process", file.path, err);
			new Notice(`Done Task: failed to process ${file.path} (see console)`);
		}
	}

	private async dryRunActiveFile(file: TFile): Promise<void> {
		try {
			const original = await this.app.vault.read(file);
			const result = moveDoneTasks(original);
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
		const raw = (cache.frontmatter as Record<string, unknown>)[OPT_IN_KEY];
		if (raw === true) return true;
		if (typeof raw === "string" && raw.toLowerCase() === "true") return true;
		return false;
	}

	// -------------------------------------------------------- loop protection

	private markSelfWrite(path: string): void {
		this.selfWrites.set(path, Date.now());
	}

	private wasRecentSelfWrite(path: string): boolean {
		const ts = this.selfWrites.get(path);
		if (ts === undefined) return false;
		const age = Date.now() - ts;
		if (age > DEBOUNCE_MS * 4) {
			this.selfWrites.delete(path);
			return false;
		}
		return true;
	}
}
