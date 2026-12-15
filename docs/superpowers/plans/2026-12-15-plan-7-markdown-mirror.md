# Plan 7 — Markdown Mirror Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep every world readable and editable as plain Markdown next to its database (foundation spec §3). The app writes one `.md` file per entity, plus a `.map.json` sidecar per map. When the user edits, adds or deletes those files outside the app, the changes come back into the world as ordinary Yjs edits.

**Architecture:** `packages/core/src/mirror.ts` is pure. It turns an entity doc into file text (`entityToMarkdown`) and file text back into a plain `MirrorEntity` (`parseEntityFile`), and does the same for map features. It also contains the minimal Markdown subset the editor can produce (`bodyToMarkdown` / `markdownToBody`). `packages/storage/src/mirror.ts` (`Mirror`) owns the files. It listens to `WorldStore.onReplicaChange`, rewrites changed entities after a 1 s debounce, and records what it last wrote in a new `mirror` table (SQLite layout v3). `scan()` reads the files, then imports each file whose content differs from the recorded text. The import is three-way: base = what the app last wrote, theirs = the file, ours = the current doc. Only the parts the user changed are applied, so concurrent app edits survive.

**Tech Stack:** TypeScript 7, Yjs 13.6, Vitest 5. One new dependency: `yaml` (eemeli/yaml, no dependencies of its own), for frontmatter that people edit by hand.

---

## Where this plan sits

Plans 1–6 and 5d are merged or implemented, and 6.5a (maps) is in progress. This plan comes before AI (8) and table features (9). Spec: foundation §3 "Storage & the Markdown mirror", features §T "Markdown mirror", §A "Local worlds & mirror", §C "Tech".

**Prerequisite:** `@worldstack/core` 312 passing, `@worldstack/storage` 89.

**Status (2026-12-15):** Tasks 1–7 are implemented: core 342 tests passing, storage 101, sync-client 29, server 104. Typecheck is clean in every package. Both desktop e2e tests pass: the browser editor test, and the native Tauri test (run with `NATIVE=1`).

## File format

```
My World/
  Character/Aria Varn.md
  Map/Ashfall.md
  Map/Ashfall.map.json
  _types/Character.yaml          written only (see "Not here")
  .worldstack/                   database, assets, snapshots; mirror state lives in world.sqlite
```

```markdown
---
id: 019b…
type: Character
exists:
  from: 12th of Ashmonth 300 AS
  to: "@The Flood of 340"
Title: Warden
Home: "[[Port Sel]]"
Ruler:
  - value: "[[House Varn]]"
    to: 300 AS
  - value: "[[House Hale]]"
    from: "@The Flood of 340"
gm:
  Secret motive: Revenge
---
Aria keeps the [[Port Sel]] lighthouse.

:::when from="340 AS" to="@The Flood of 340#end"
She drowned in the flood.
:::
```

- **Keys:** `id`, `type`, optional `name` (only when the file name can't hold the exact name), optional `exists`, field labels, and `gm` for GM-only fields (§A). If a field's label repeats an earlier label or one of the reserved keys, the label gets ` (2)`, ` (3)` and so on.
- **Values by kind:** text, number and boolean are written as themselves. A date is written as text in the world's default calendar (as `{day, precision, circa}` if there is no calendar). Select and image values are strings, or lists when the field takes many. A link is `"[[Name]]"`, or a list of those when it takes many, and becomes `"[[Name|id]]"` when two entities share the name. A list field is a list of strings. Any timelined value is a list of `{value, from?, to?}`.
- **Bounds:** written as date text in the default calendar. `@Name` is the start of that event, `@Name#end` its end. An anchor whose event no longer exists is written as `@id`.
- **Body:** paragraphs, `#`–`######` headings, `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `-` and `1.` lists (nested by two spaces), `>` quotes, fenced code with language, `---` rules, and hard breaks (a trailing `\`). Mentions are `[[Name]]` or `[[Name|id]]`. Any dated top-level block sits inside `:::when from="…" to="…"` and `:::`.
- **Map sidecar:** `{"base": {"kind":"image","hash":"…"} | null, "pins": [{"id": "<uuid>", "at": [x, y], "entity": "[[Name]]"}]}`. A pin without an `id` is new and gets one.
- **File names:** `<Type name>/<Entity name>.md`, with `/ \ : * ? " < > |` and control characters replaced by `_`. A file name already taken by another entity of the same type gets ` (2)` and so on. Entity identity always comes from the frontmatter `id`.

## Decisions made in this plan

- **The database stays the source of truth.** The mirror is rewritten from it. A file is overwritten only when its content still matches what the app last wrote. A file the user changed is imported first. A file that does not parse is left alone and reported in `mirror.problems` until it parses again (foundation spec §3, "Bad external Markdown/YAML").
- **Three-way import.** Fields: a field the user changed in the file (file ≠ base) is set; fields they didn't touch keep the doc's current value. Body: the run of top-level blocks that changed between base and file replaces the same run in the current doc, found through the unchanged blocks before and after it. Concurrent app edits elsewhere in the body are kept. Map pins: pins that were added, moved or deleted in the sidecar are applied by pin id.
- **Values that don't validate are skipped and reported, never forced.** `setField` validation applies to the mirror like any other edit. An unknown `[[Name]]` in a link field is a problem, not a new entity.
- **New file** in a type folder (no `id`): a new entity of that type is created, named after the file, and the file is rewritten with its `id`. **Deleted file** whose entity the mirror wrote: the entity goes to the in-app trash. **Renamed file** with a known `id`: the entity is renamed to the new file name.
- **Watching is polling.** The platform has no file watcher, and adding one to the Tauri side is a separate change. The desktop calls `scan()` when the window gains focus and every 5 s while the world is open. That costs one read per mirrored file per scan. If large worlds make it slow, add a native watcher or an mtime check to the `Fs` port.
- **Who imports:** `Mirror` takes `canWrite(entityId)`. Files for entities the user may not edit are re-exported over, not imported. Read-only, revoked and newer-schema worlds only export.
- **Not here:** importing `_types/*.yaml` (type edits stay in the app; the files are written for reference), `:::secret` blocks and the per-player mirror (they need the GM docs of Plan 9; until then GM-only *fields* go under `gm:` in every mirror the user's local data holds), tables and images in the body (the editor doesn't offer them yet), the in-app warning UI beyond a status line.

## Conventions for every task

- Work from the repo root. TDD: write the test, watch it fail, implement, watch it pass.
- End every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File structure

```
packages/core/src/
  markdown.ts   bodyToMarkdown / markdownToBody: the editor's block subset ↔ Markdown, mentions as [[…]]
  mirror.ts     entity ↔ frontmatter + body text; map sidecar; file names; three-way apply
packages/core/test/
  markdown.test.ts, mirror.test.ts
packages/storage/src/
  mirror.ts     Mirror: debounced export, mirror table, scan/import, trash on delete
  migrate.ts    layout v3: CREATE TABLE mirror (path PRIMARY KEY, entity, text)
  world-store.ts  withEntity(id, fn): read an entity without loading it into memory for good
packages/storage/test/
  mirror.test.ts
packages/ui/src/workspace.tsx   start the mirror with the world, scan on focus and every 5 s
```

## Tasks

### Task 1 — Body Markdown (core)

- [ ] Tests: each node type round-trips (`markdownToBody(bodyToMarkdown(x))` gives the same XML). Marks combine. Mentions resolve by name and by `Name|id`, and an unknown name stays text. Dated blocks round-trip through `:::when`. Unknown Markdown (tables, HTML) arrives as a plain paragraph and is never dropped.
- [ ] Implement `markdown.ts`. It takes `names: (id) => string` for writing and `lookup: (name) => id | undefined` for reading, so it has no dependency on the index.

### Task 2 — Entity files (core)

- [ ] Tests: every field kind, including timelines and event anchors, round-trips through `entityToMarkdown` → `parseEntityFile`. `gm:` holds GM-only fields. Duplicate and reserved labels are handled. `name:` appears only when the file name differs. Bad YAML gives a `MirrorParseError`.
- [ ] Implement `mirror.ts`: `fileName`, `entityToMarkdown`, `parseEntityFile`, `mapSidecar`, `parseMapSidecar`.

### Task 3 — Three-way apply (core)

- [ ] Tests: a changed field is set and an untouched field keeps a concurrent doc edit. A changed middle block replaces only that block while a concurrent edit to another block survives. A changed `exists` is applied. Invalid values return problems and leave the doc unchanged. Pins are added, moved and deleted.
- [ ] Implement `applyEntityFile(index, doc, base, theirs)` and `applyMapSidecar(doc, base, theirs)`. Both return `string[]` problems.

### Task 4 — Mirror table (storage)

- [ ] `DB_VERSION = 3`, with `CREATE TABLE mirror (path TEXT PRIMARY KEY, entity TEXT NOT NULL, text TEXT NOT NULL)`. Update the migrate test.
- [ ] `WorldStore.withEntity(id, fn)`: queued read through the existing `#withDoc`.

### Task 5 — Export (storage)

- [ ] Tests: entities appear as files after `mirror.flush()`. An edit rewrites the file. A rename moves it and removes the old file. Trash removes it. A file edited by the user is not overwritten. The map sidecar is written. `_types/<name>.yaml` is written.
- [ ] Implement `Mirror.start()`, which subscribes to `onReplicaChange`, plus the 1 s debounce, `flush()` and `stop()`.

### Task 6 — Import (storage)

- [ ] Tests: an external edit merges with a concurrent Yjs edit, as the foundation spec's testing list asks. A new file creates an entity and gets its id written back. A deleted file trashes the entity. A renamed file renames the entity. A bad YAML file is reported and left untouched until fixed. A file for an entity `canWrite` refuses is re-exported over.
- [ ] Implement `Mirror.scan()`.

### Task 7 — Desktop wiring (ui)

- [ ] Start a `Mirror` when a world opens and stop it on close. Scan on window focus and every 5 s. Show `mirror.problems` in the status line.
- [ ] Update `docs/HANDOFF.md`, the `apps/desktop/README.md` usage notes, and run `graphify update .`.
