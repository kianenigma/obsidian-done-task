# Done Task

[![CI](https://github.com/kianenigma/obsidian-done-task/actions/workflows/ci.yml/badge.svg)](https://github.com/kianenigma/obsidian-done-task/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/kianenigma/obsidian-done-task?sort=semver)](https://github.com/kianenigma/obsidian-done-task/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Tick a task, and it files itself away.** Done Task is an
[Obsidian](https://obsidian.md) plugin that moves completed tasks to a
`## Done` section at the bottom of the note, together with their sub-tasks
and the headings they lived under, so your list only shows what's left.

<p align="center">
  <img src="docs/demo.gif" alt="Ticking tasks in Obsidian: each completed task, with its sub-tasks and Tasks-plugin done date, moves under a Done heading that repeats the Week 49 and Work headings it came from" width="640">
</p>

- **Opt-in per note.** Only notes with `done-task: true` in their frontmatter
  are touched.
- **Whole trees, only when finished.** A task moves with all of its nested
  sub-tasks, and only once every one of them is ticked.
- **Keeps its context.** The archive repeats the task's heading path
  (`# Week 49` → `## Work`), so you can always see where it came from.
- **Plays well with [Tasks](https://github.com/obsidian-tasks-group/obsidian-tasks).**
  It waits for Tasks to stamp its `✅ 2026-12-07` done date, and keeps it.
- **Safe.** Code blocks, recurring-task replacements and half-done trees are
  left alone, and running it twice changes nothing.

## Quick start

1. Install **Done Task** from **Settings → Community plugins → Browse** and
   enable it.
2. Add this to the top of a note:

   ```yaml
   ---
   done-task: true
   ---
   ```

3. Tick a task. About a second after your last edit, it moves under `## Done`.

| Before | After |
|:---:|:---:|
| ![A weekly plan with open tasks under Week 49 → Work and Home](docs/before.png) | ![The same note after ticking tasks: open tasks stay put, finished ones sit under Done, grouped by their original headings](docs/after.png) |

## How it decides what moves

A **root task** is a checkbox that isn't nested under another checkbox. When a
root task is ticked **and** every sub-task under it is ticked too, the whole
block moves:

```markdown
- [x] Prepare the Q1 roadmap        ← moves, with both sub-tasks
    - [x] Collect input from the team
    - [x] Write the first draft
- [x] Ship the release              ← stays: one sub-task is still open
    - [ ] Write the changelog
```

Moved tasks land under `## Done` (created at the end of the note if missing),
beneath a copy of the headings they were under. Tasks that share a heading path
share one group, and newly finished tasks go to the top of their group:

```markdown
## Done

# Week 49
## Work
- [x] Prepare the Q1 roadmap ✅ 2026-12-07
    - [x] Collect input from the team
    - [x] Write the first draft ✅ 2026-12-07
- [x] Review the sync-service PR ✅ 2026-12-07

# Week 49
## Home
- [x] Fix the bike tyre ✅ 2026-12-07
```

Anything already under `## Done` is never scanned again.

<details>
<summary><b>Full behaviour reference</b></summary>

| Situation | Behaviour |
|---|---|
| Note lacks `done-task: true` in frontmatter | Nothing happens. `true` and `"true"` both opt in. |
| Root task `[x]`, no children | Moved. |
| Root task `[x]`, all descendants `[x]` (any depth) | Whole block moved. |
| Root task `[x]`, any descendant not `[x]` | Not moved. |
| Root task `[ ]` | Not moved. |
| Task nested under another task | Never moved on its own; it moves with its root. |
| Task nested under a plain list item (`- Project X`) | Counts as a root task. |
| Tasks done date (`✅ 2026-07-06`) | Kept as is. |
| Recurring `🔁` task, Tasks has produced `[ ] new` + `[x] old ✅ date` | Only the `[x]` line moves; the new `[ ]` stays. |
| `[X]` (capital) | Treated as done. |
| `[/]`, `[-]`, `[>]`, … | Not done (same as the Tasks default). |
| Blank lines inside a task block | Kept when the block moves. |
| Tab-indented lists | One indent level per tab. |
| `## Done` already exists | New blocks are added to the top of it. |
| No `## Done` yet | Created at the end of the note. |
| Task under nested headings (`#` → `##` → `###`) | The full path is repeated, at the original levels, under `## Done`. |
| Two tasks with the same heading path | Grouped under one copy of the path, in file order. |
| A matching group already exists under `## Done` | New tasks join that group instead of starting a new one. |
| Task above the first heading | Moved directly under `## Done`, with no heading copy. |
| Task or heading inside a fenced code block | Ignored: code blocks are literal text. |
| CRLF line endings | Supported; line endings are preserved. |
| Numbered-list tasks (`1. [x]`), tasks in blockquotes or callouts | Not handled; left where they are. |
| Running twice on the same note | The second run changes nothing. |

</details>

## Commands

<img src="docs/commands.png" alt="Command palette showing the two Done Task commands" width="640">

- **Move done tasks in active file** runs on the current note right away,
  **even without** the `done-task` frontmatter, and tells you how many tasks
  moved. Handy for one-off clean-ups, or when automatic processing is off.
- **Move done tasks in active file (dry-run)** writes the result to
  `<note>_dryrun.md` next to the note and opens it in a new tab, so you can
  preview the change. The original note is not touched.

Both can be bound to hotkeys in **Settings → Hotkeys**.

## Settings

<img src="docs/settings.png" alt="Done Task settings: opt-in frontmatter key, archive heading, process automatically on edit, debounce delay, show notice" width="640">

| Setting | Default | What it does |
|---|---|---|
| Opt-in frontmatter key | `done-task` | The frontmatter key that must be `true` for a note to be processed. |
| Archive heading | `## Done` | Where finished tasks go. Any Markdown heading works, e.g. `### Archive`. |
| Process automatically on edit | On | Turn off to move tasks only with the command. |
| Debounce delay (ms) | `800` | How long a note must be quiet before tasks move. |
| Show notice when tasks move | Off | Show a notification after each automatic move. |

## Working with the Tasks plugin

When you tick a checkbox in a note that Tasks manages, two writes happen in
quick succession: the checkbox flips, then Tasks appends the `✅` done date.
Done Task waits until the note has been quiet for the debounce delay (800 ms by
default, well above the time Tasks needs) and only then moves the task, so the
date always comes along. Its own writes are ignored, so it never loops.

## Installation

**From Community plugins:** open **Settings → Community plugins**, turn off
**Restricted mode** if needed, select **Browse**, search for **Done Task**,
then **Install** and **Enable**.

**Manually:** download `main.js` and `manifest.json` from the
[latest release](https://github.com/kianenigma/obsidian-done-task/releases/latest),
put them in `<your vault>/.obsidian/plugins/done-task/`, reload Obsidian, and
enable **Done Task** under **Settings → Community plugins**.

Works on desktop and mobile, Obsidian 1.4 or later.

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

<details>
<summary><b>Trying it in a vault, tests, layout and releasing</b></summary>

### Try it in a vault

```bash
npm run build
node scripts/install-in-vault.mjs ~/path/to/your/vault   # or: test-vault
```

This copies `main.js` and `manifest.json` into
`<vault>/.obsidian/plugins/done-task/`. For live development, symlink the repo
to `<vault>/.obsidian/plugins/done-task`, run `npm run dev`, and use the
[Hot Reload](https://github.com/pjeby/hot-reload) plugin.

The bundled `test-vault/` has sample notes (`Daily.md`, `Nested.md`,
`Recurring.md`, `Sectioned.md`, `With Done Section.md`, `Not Opted In.md`).
`node scripts/install-tasks-into-vault.mjs test-vault` also installs the Tasks
plugin there. To see what the transform does to each note without starting
Obsidian, run `npx tsx scripts/qa-transform.mjs`.

### Tests

- **Unit tests** (`test/unit/`) cover the pure `moveDoneTasks(content)`
  transform: nesting rules, heading paths and grouping, existing and missing
  `## Done`, Tasks done dates and recurring tasks, tabs, `[X]`, other statuses,
  code fences, CRLF, custom archive headings and idempotency.
- **End-to-end tests** (`test/e2e/`) use
  [wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service)
  to run the built plugin inside real Obsidian against `test-vault/`. CI runs
  them on the oldest supported and the latest Obsidian. Set
  `OBSIDIAN_VERSIONS` to choose versions locally (see `wdio.conf.mts`).

### Layout

```
src/
  main.ts        # Plugin class: events, debounce, opt-in gate, commands, settings
  mover.ts       # Pure transform: moveDoneTasks(content) → { changed, content }
  parser.ts      # Task-line parsing, frontmatter split, code fences, indents
test/unit/       # Vitest tests for the pure transform
test/e2e/        # WebdriverIO tests inside Obsidian
test-vault/      # Sample vault with fixture notes
docs/            # README images
scripts/         # Install-into-vault and QA helpers
```

### Releasing

1. On an up-to-date `main`, run `npm run release -- patch` (or `minor`,
   `major`, or an exact `x.y.z`). This updates `package.json`,
   `package-lock.json`, `manifest.json` and `versions.json`, commits them, and
   creates a tag without a `v` prefix. It works even with npm's
   `ignore-scripts` turned on, unlike plain `npm version`.
2. Push the commit and the tag with the command it prints, e.g.
   `git push origin main 0.2.2`. The **Release** workflow checks the versions,
   lints, tests, builds and opens a **draft** GitHub release with `main.js` and
   `manifest.json`.
3. Review and publish the draft release.

CI fails on any push where these version files disagree
(`npm run check-versions`).

</details>

## License

MIT. See [LICENSE](LICENSE).
