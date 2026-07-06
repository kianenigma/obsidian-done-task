# Test Vault

Open this directory in Obsidian ("Open folder as vault" → pick this folder) to
try the Done Task plugin against realistic notes.

## Notes bundled here

- **`Daily.md`** — a note with `done-task: true` and mixed pending / done items.
- **`Nested.md`** — deeply-nested tasks; only fully-done trees should move.
- **`Recurring.md`** — a recurring task line pair that the Obsidian Tasks plugin
  would produce; verifies only the `[x]` line moves.
- **`With Done Section.md`** — already has a `## Done` heading with prior entries.
- **`Sectioned.md`** — tasks live under `# Journal` / `## Dailies` / `## Weekly` / `### Reviews`; verifies each moved block keeps its full heading path under `## Done`.
- **`Not Opted In.md`** — no frontmatter flag; the plugin must leave this alone.

## Plugins installed

The vault ships with two community plugins pre-enabled:

- `done-task` — the plugin under development (its `main.js` and `manifest.json`
  are copied here by `npm run install-in-vault -- test-vault`).
- `obsidian-tasks-plugin` — downloaded automatically by
  `node scripts/install-tasks-into-vault.mjs test-vault` (see repo README).

## Try it

1. Build the plugin from the repo root: `npm run build`.
2. Copy the fresh build into the vault: `npm run install-in-vault -- test-vault`.
3. Open this folder in Obsidian and enable the two plugins (Settings →
   Community plugins).
4. Open `Daily.md` and toggle a checkbox in Reading view (or edit the source).
   Within ~1 s the completed task should jump under `## Done` at the bottom.
