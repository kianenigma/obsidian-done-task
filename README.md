# Done Task — Obsidian Plugin

An Obsidian community plugin that **auto-moves completed tasks under a `## Done`
heading** for any note that opts in via a `done-task: true` frontmatter flag —
preserving the surrounding heading context so archived tasks stay legible.

It is designed to coexist with the [Obsidian Tasks
plugin](https://github.com/obsidian-tasks-group/obsidian-tasks): when Tasks
appends a `✅ YYYY-MM-DD` done-date after you tick a checkbox, this plugin
**waits for that write to settle** and then moves the task, preserving the
date.

## What it does, in one paragraph

For every note whose YAML frontmatter contains `done-task: true`, whenever a
top-level task becomes fully complete (its own checkbox is `[x]` **and** every
nested sub-task at every depth is also `[x]`), the plugin moves the whole task
block — the root task plus all its indented descendants — to a `## Done`
section at the bottom of the file, **preserving the full chain of ATX headings
that contained the task**. If a task lived under `# Journal` / `## Dailies`,
those headings are duplicated under `## Done` and the task lands beneath them;
if two tasks share a heading path, they group under a single duplicated
heading. If no `## Done` heading exists yet, one is created. Content already
under `## Done` is never re-scanned, so the transform is idempotent.

## Behavior spec

| Situation | Behavior |
|---|---|
| Note lacks `done-task: true` in frontmatter | Plugin does nothing. |
| Root task `[x]`, no children | Moved under `## Done`. |
| Root task `[x]`, all descendants `[x]` (any depth) | Entire block moved. |
| Root task `[x]`, any descendant not `[x]` | **Not moved.** |
| Root task `[ ]`, descendants irrelevant | **Not moved.** |
| Task is itself nested under another task | Never treated as a candidate; only root tasks are moved. |
| Task is nested under a non-task list item (`- Project X`) | The `[x]` counts as a root task and can be moved. |
| Task has an Obsidian Tasks done-date like `✅ 2026-07-06` | Preserved verbatim. |
| Recurring `🔁` task, Tasks plugin has produced `[ ] new` + `[x] old ✅ date` | Only the `[x]` line moves; the fresh `[ ]` stays. |
| `## Done` heading already exists | New blocks are prepended to the top of that section. |
| No `## Done` heading yet | One is created at the very end of the file. |
| Blank lines inside a task block | Preserved when the block moves. |
| Tab-indented lists | Treated as one indent level per tab. |
| Task status is `[X]` (capital) | Treated as done. |
| Task status is `[/]`, `[-]`, `[>]`, ... | **Not treated as done** (matches Tasks-plugin default behavior). |
| Task lives under `## Dailies` | Move includes a duplicated `## Dailies` heading; the task sits beneath it inside the `## Done` area. |
| Task lives under nested headings (`# H1` → `## H2` → `### H3`) | Full path is duplicated in-order, at original levels, under `## Done`. |
| Two tasks share the same heading path | Grouped under a single duplicated heading (file order preserved). |
| A duplicated group already exists in the moved area from a prior run | New tasks are prepended into that existing group, not into a new one. |
| Task is at the top of the file (no heading above it) | Moved directly beneath `## Done` with no duplicated heading (the "headless" group). |
| Any ancestor heading happens to be `## Done` | Skipped in the duplicated path (we never duplicate our own marker). |
| Running the plugin twice on the same file | Second run is a no-op — the transform is idempotent. |

## Install into your own vault

Pick one of the three paths below.

### A. Manual install from a release build (recommended for daily use)

1. Clone this repo and build a release bundle:

    ```bash
    git clone <this-repo-url> obsidian-done-task
    cd obsidian-done-task
    npm install
    npm run build
    ```

    This produces `main.js` at the repo root, alongside the checked-in
    `manifest.json`.

2. Copy the plugin into your vault's plugins directory:

    ```bash
    node scripts/install-in-vault.mjs ~/path/to/your/vault
    ```

    The script writes `main.js` + `manifest.json` (+ `styles.css` if you add
    one) into `<vault>/.obsidian/plugins/done-task/`.

3. Open Obsidian → Settings → **Community plugins** → make sure the browser is
   ON → find **"Done Task"** in the *Installed plugins* list → toggle it on.

4. Open (or create) a note with this frontmatter:

    ```markdown
    ---
    done-task: true
    ---

    - [ ] not done yet
    - [x] this one is done
    ```

    Save the file. Within about a second, the completed task will jump under a
    fresh `## Done` heading at the bottom of the note.

### B. Live-development install (auto-reload on rebuild)

Use this when you are hacking on the plugin itself and want changes to appear
in Obsidian without manual reinstalls.

1. Install the [hot-reload
   plugin](https://github.com/pjeby/hot-reload) into your vault (drop
   its `main.js` + `manifest.json` into `.obsidian/plugins/hot-reload/`, then
   enable it in Settings).

2. Symlink this repo directly into the vault:

    ```bash
    ln -s "$(pwd)" ~/path/to/your/vault/.obsidian/plugins/done-task
    ```

3. Run the watch build:

    ```bash
    npm run dev
    ```

   Every save rebuilds `main.js`; `hot-reload` detects the change and reloads
   the plugin inside Obsidian.

### C. Try it against the bundled `test-vault/`

The repo ships a `test-vault/` with several realistic sample notes.

```bash
npm install
npm run build
node scripts/install-in-vault.mjs test-vault

# Optional: also install the Obsidian Tasks plugin into the same vault so you
# can experience the intended coexistence:
node scripts/install-tasks-into-vault.mjs test-vault
```

Then in Obsidian: `File → Open vault… → Open folder as vault → pick
test-vault/`. Enable **Done Task** (and optionally **Tasks**) under Settings →
Community plugins. Open any of the sample notes:

- `Daily.md` — a mix of pending and completed tasks with `✅` done-dates.
- `Nested.md` — deep nested trees; only the fully-completed subtree moves.
- `Recurring.md` — a Tasks-style recurring pair; only the `[x]` line moves.
- `With Done Section.md` — an existing `## Done` section is prepended to.
- `Not Opted In.md` — no frontmatter flag; the plugin must leave it alone.

## Usage — the frontmatter contract

Add this to any note you want the plugin to manage:

```yaml
---
done-task: true
---
```

That is the only opt-in. Either the boolean `true` or the string `"true"` is
accepted. Any other value (including `false` or the property being absent) is
a hard no — the plugin will not touch the file.

There are also two manual commands in the command palette (bound to whatever
shortcut you assign in Settings → Hotkeys):

- **Done Task: Move done tasks in active file** — runs the transform on the
  currently-active file **regardless of the `done-task` frontmatter flag**.
  Useful for ad-hoc archives or one-off cleanups.

- **Done Task: Move done tasks in active file (dry-run)** — same transform,
  but writes the result to a sibling file named `{stem}_dryrun.md` (overwrites
  if it already exists) and opens it in a new leaf so you can eyeball the diff
  before committing. The original file is never touched.

### Heading-context example

Given this note:

```markdown
---
done-task: true
---

# Journal

- [ ] top-level pending
- [x] top-level done

## Dailies

- [ ] read a paper
- [x] 30 min walk ✅ 2026-07-06

## Weekly

### Reviews

- [x] retro notes ✅ 2026-07-06
- [ ] plan next sprint
```

After the plugin runs you get:

```markdown
---
done-task: true
---

# Journal

- [ ] top-level pending

## Dailies

- [ ] read a paper

## Weekly

### Reviews

- [ ] plan next sprint

## Done

# Journal
- [x] top-level done

# Journal
## Dailies
- [x] 30 min walk ✅ 2026-07-06

# Journal
## Weekly
### Reviews
- [x] retro notes ✅ 2026-07-06
```

Each moved block carries its full heading path (shallowest-first), so you can
always tell at a glance where an archived task originally lived. Tasks that
share a heading path — e.g. two done items both under `## Dailies` — collapse
into a single duplicated `## Dailies` group instead of repeating the heading.

## Testing this repo

Two layers of tests ship with the plugin:

### Unit tests (fast, always runs)

32 scenario tests exercise the pure `moveDoneTasks(content)` transform:

```bash
npm run test:unit
```

The scenarios cover: happy path, no-op, nested with an undone child, nested
all-done at multiple depths, existing `## Done` heading, missing `## Done`,
preserved Tasks-plugin done-date, recurring `🔁` pattern, idempotency, tab
indentation, capital `[X]`, non-task list parent, multiple blocks in one pass,
blocks under `## Done` never re-scanned, blank lines inside a block,
non-standard status characters, single-level heading preservation, deeply
nested heading paths (H1 → H2 → H3), heading-group deduplication, matching
existing groups in the moved area, and the `## Done` heading being skipped in
ancestry.

### End-to-end tests (real Obsidian, opt-in)

Powered by
[wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service),
which downloads a real Obsidian binary, spins up a sandboxed instance against
`test-vault/`, installs this plugin into it, and drives it via WebdriverIO.

```bash
npm run test:e2e
```

The first run downloads Obsidian (~200 MB) into `.obsidian-cache/`. Subsequent
runs reuse the cache. On CI, set the `OBSIDIAN_VERSIONS` environment variable
to pin versions (see `wdio.conf.mts`).

The E2E specs live in `test/e2e/plugin.e2e.ts` and cover: the happy path with
frontmatter opt-in, the "no opt-in → no change" invariant, and the nested
"child unchecked → don't move" rule.

### Manual QA against the fixtures

For a fast eyeball diff of what the transform does to each `test-vault/*.md`,
without spinning up Obsidian:

```bash
npx tsx scripts/qa-transform.mjs
```

## Develop from source

```bash
git clone <this-repo-url> obsidian-done-task
cd obsidian-done-task
npm install

# One-shot production build (produces main.js at repo root):
npm run build

# Watch build for live development:
npm run dev

# Run unit tests:
npm run test:unit

# Watch unit tests during a TDD loop:
npm run test:unit:watch
```

Layout:

```
src/
  main.ts        # Plugin class — event wiring, debounce, opt-in gate, atomic write
  mover.ts       # Pure transform: moveDoneTasks(content) → { changed, content }
  parser.ts      # Task-line parsing, frontmatter split, indent measurement
test/
  unit/          # Vitest scenario tests for the pure transform
  e2e/           # WebdriverIO E2E test that exercises the plugin inside Obsidian
test-vault/      # Sample vault with realistic fixture notes
scripts/
  install-in-vault.mjs         # Copy built plugin into any vault
  install-tasks-into-vault.mjs # Fetch obsidian-tasks-plugin release into a vault
  qa-transform.mjs             # Diff-print the transform over every fixture
manifest.json    # Obsidian plugin manifest
esbuild.config.mjs
tsconfig.json
```

## How the "wait for Tasks plugin" logic works

When the user toggles a checkbox in a note that Obsidian Tasks manages, two
writes happen in rapid succession: the checkbox flips (`[ ]` → `[x]`), then
Tasks appends the `✅ YYYY-MM-DD` done-date. Reading the file between those
two writes would miss the date and produce an ugly move.

Rather than trying to intercept the Tasks plugin's internal event stream (it
does not emit one publicly), this plugin listens to `vault.on("modify")` and
`metadataCache.on("changed")` and **debounces** per-file with an 800 ms window.
As long as writes keep landing on a given file, the timer keeps resetting. The
transform runs only after the file has been quiet for 800 ms — comfortably
above the sub-100 ms latency of the Tasks-plugin write path — at which point
the done-date is guaranteed to be on disk.

The plugin also short-circuits its own writes: after every transform it marks
the file's path with a timestamp, and the next `modify` event within four
debounce windows is ignored. Combined with the transform's own idempotency
(content already under `## Done` is never re-scanned), this guarantees no
feedback loop.

## License

MIT. See LICENSE.
# obsidian-done-task
