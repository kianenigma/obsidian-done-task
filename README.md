# Done Task

An [Obsidian](https://obsidian.md) plugin that **auto-moves completed tasks
under a `## Done` heading** in any note that opts in via `done-task: true`
frontmatter, keeping the headings the task lived under so archived tasks stay
legible.

It is designed to coexist with the [Tasks
plugin](https://github.com/obsidian-tasks-group/obsidian-tasks): when Tasks
appends a `✅ YYYY-MM-DD` done-date after you tick a checkbox, this plugin
**waits for that write to settle** and then moves the task, preserving the
date.

Compared to other "move done tasks" plugins, Done Task:

- only touches notes you opt in, one by one, via frontmatter;
- moves a task together with all of its nested sub-tasks, and only when the
  whole tree is complete;
- copies the task's heading path (`# Journal` → `## Dailies`) into the archive
  so you can see where it came from;
- leaves code blocks, recurring-task replacements and partial trees alone.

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

## Installation

### From Community plugins

1. Open **Settings → Community plugins** and turn off **Restricted mode** if
   it is on.
2. Select **Browse**, search for **Done Task**, then **Install** and
   **Enable**.

### Manually

1. Download `main.js` and `manifest.json` from the [latest
   release](https://github.com/kianenigma/obsidian-done-task/releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/done-task/`.
3. Reload Obsidian and enable **Done Task** under **Settings → Community
   plugins**.

## Quick start

Add this frontmatter to a note:

```markdown
---
done-task: true
---

- [ ] not done yet
- [x] this one is done
```

Within about a second of your last edit, the completed task moves under a
fresh `## Done` heading at the bottom of the note.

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
| Task or heading inside a fenced code block (```` ``` ```` / `~~~`) | Ignored — code blocks are literal text and are never touched. |
| File uses CRLF line endings | Processed normally; line endings are preserved. |
| Numbered-list tasks (`1. [x]`) or tasks inside blockquotes/callouts | Not handled — left where they are. |
| Running the plugin twice on the same file | Second run is a no-op — the transform is idempotent. |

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

There are also two manual commands in the command palette (assign hotkeys in
Settings → Hotkeys if you like):

- **Done Task: Move done tasks in active file** — runs the transform on the
  currently-active file **regardless of the `done-task` frontmatter flag**.
  Useful for ad-hoc archives or one-off cleanups. Always reports how many
  tasks moved.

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

## Settings

| Setting | Default | What it does |
|---|---|---|
| Opt-in frontmatter key | `done-task` | The frontmatter key that must be `true` for a note to be processed. |
| Archive heading | `## Done` | Heading completed tasks are collected under. Must be a Markdown heading (`#` to `######`), e.g. `### Archive`. |
| Process automatically on edit | on | Turn off to only move tasks via the command. |
| Debounce delay (ms) | `800` | How long a note must be quiet before tasks move. |
| Show notice when tasks move | off | Show a notification after each automatic move. |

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

## Development

```bash
git clone https://github.com/kianenigma/obsidian-done-task.git
cd obsidian-done-task
npm install

npm run dev         # watch build, writes main.js
npm run build       # type-check + production build
npm run lint        # ESLint with Obsidian's official plugin rules
npm run test:unit   # fast unit tests for the pure transform
npm run test:e2e    # real Obsidian via WebdriverIO (downloads Obsidian on first run)
```

### Try it in a vault

```bash
npm run build
node scripts/install-in-vault.mjs ~/path/to/your/vault   # or: test-vault
```

This copies `main.js` + `manifest.json` into
`<vault>/.obsidian/plugins/done-task/`. For live development, symlink the repo
into `<vault>/.obsidian/plugins/done-task`, run `npm run dev`, and use the
[Hot Reload](https://github.com/pjeby/hot-reload) plugin.

The bundled `test-vault/` has realistic sample notes (`Daily.md`, `Nested.md`,
`Recurring.md`, `Sectioned.md`, `With Done Section.md`, `Not Opted In.md`).
`node scripts/install-tasks-into-vault.mjs test-vault` also installs the Tasks
plugin there so you can check the coexistence. To eyeball what the transform
does to each fixture without starting Obsidian:

```bash
npx tsx scripts/qa-transform.mjs
```

### Tests

- **Unit tests** (`test/unit/`) exercise the pure `moveDoneTasks(content)`
  transform: nesting rules, heading paths and grouping, existing/missing
  `## Done`, Tasks done-dates and recurring tasks, tabs, `[X]`, non-done
  statuses, code fences, CRLF, custom archive headings and idempotency.
- **End-to-end tests** (`test/e2e/`) use
  [wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service)
  to run the built plugin inside a real Obsidian against `test-vault/`. Set
  `OBSIDIAN_VERSIONS` to pin versions (see `wdio.conf.mts`).

### Layout

```
src/
  main.ts        # Plugin class: events, debounce, opt-in gate, commands, settings
  mover.ts       # Pure transform: moveDoneTasks(content) → { changed, content }
  parser.ts      # Task-line parsing, frontmatter split, code fences, indents
test/unit/       # Vitest tests for the pure transform
test/e2e/        # WebdriverIO tests inside Obsidian
test-vault/      # Sample vault with fixture notes
scripts/         # Install-into-vault and QA helpers
```

### Releasing

1. `npm version patch` (or `minor` / `major`). This updates `package.json`,
   `manifest.json` and `versions.json`, commits, and creates a tag without a
   `v` prefix.
2. `git push --follow-tags`. The **Release** workflow lints, tests, builds and
   opens a **draft** GitHub release with `main.js` and `manifest.json`.
3. Review and publish the draft release.

## License

MIT. See [LICENSE](LICENSE).
