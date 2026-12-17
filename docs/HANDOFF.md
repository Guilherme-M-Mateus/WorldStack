# WorldStack — Handoff for the next session

Read this first. It records what the repo doesn't: where the work stands, how it has been done, and what's open. Everything else is in `docs/superpowers/specs/` (what to build) and `docs/superpowers/plans/` (how each piece was built).

## What WorldStack is

An open-source worldbuilding suite for tabletop GMs: a Tauri + React desktop app, local-first with optional live sync to a self-hosted server, user-defined entity types, in-world time (custom calendars, dated facts, a time slider), GM secrets with per-player reveals, an AI assistant that only proposes edits, and later maps, a terrain generator, timelines, family trees, publishing and languages.

- Specs: `foundation-design.md` (architecture, storage, sync, data safety), `features-design.md` (§T in-world time, §A roles/secrets, §B sessions, §C–§F later modules), `visual-design.md` (Illuminated Codex look).

## Where it stands (2026-12-16)

| Plan | Package | State |
|---|---|---|
| 1 Scaffold + core data model | `packages/core` | merged |
| 2 Storage (SQLite, search, trash, snapshots) | `packages/storage` | merged |
| 3 Calendars and dates | `packages/core` | merged |
| 4 Dated facts (timelines, existence, anchors) | `packages/core`, `packages/storage` | merged |
| 5a Server foundation (accounts, invites, roles) | `apps/server` | merged |
| 5b Sync (Hocuspocus, access, validation) | `apps/server`, `packages/core` | merged in PR #6 |
| 5c Sync client | `packages/sync-client`, storage, server | merged in PR #7 |
| **5d Packaging (entry point, Docker, Caddy)** | `apps/server` | implemented |
| 6 UI + desktop shell (with the time slider) | `packages/ui`, `apps/desktop` | [local implementation](../apps/desktop/README.md) |
| **6.5a Interactive maps** | [Features §C](superpowers/specs/2026-12-14-worldstack-features-design.md#c-maps-phase-2) | Implemented with tiles, scale, grids, layers, nested maps and reveals. See [desktop usage](../apps/desktop/README.md#interactive-maps) |
| **6.5b Procedural terrain** | [Features §D](superpowers/specs/2026-12-14-worldstack-features-design.md#d-terrain-generator-phase-2) | Implemented in core and the desktop map editor. See [terrain usage](../apps/desktop/README.md#procedural-terrain) |
| **7 Markdown mirror** | [Plan 7](superpowers/plans/2026-12-15-plan-7-markdown-mirror.md): `packages/core` (markdown, mirror), `packages/storage` (Mirror, layout v3), `packages/ui` | implemented; unit tests and desktop e2e (browser and native) pass. Types YAML is written only |
| 8 AI | [Plan 8 design](superpowers/specs/2026-12-15-plan-8-ai-assistant-design.md): [8a core](superpowers/plans/2026-12-15-plan-8a-ai-core.md) (`packages/ai`, storage layout v5, desktop `ai.rs`/`mcp.rs`, `packages/ui` assistant), [8b rules knowledge base](superpowers/plans/2026-12-15-plan-8b-rules-knowledge-base.md) (Open5e, shared `rules.sqlite`, desktop `open5e.rs`), [8c table assistant](superpowers/plans/2026-12-15-plan-8c-table-assistant.md) (`packages/ai/src/table`, `packages/ui/src/table.tsx`) | 8a, 8b and 8c implemented, [usage](../apps/desktop/README.md#assistant). Kept NPCs start secret. Before release: check SRD 5.1/5.2 attribution text against the SRD PDFs and have the OGL 1.0a handling reviewed. [8d assistant tools](superpowers/plans/2026-12-16-plan-8d-assistant-tools.md): implemented (change sets, map pins, vision, chat formatting). |
| 9 Table features | [Plan 9](superpowers/plans/2026-12-16-plan-9-table-features.md): 9a secrets and reveals, 9b sessions, Run and Journal, 9c player characters and notes | 9a, 9b and 9c implemented, see [usage](../apps/desktop/README.md#player-characters-and-notes). Desktop e2e includes a browser walk against a temporary synced server (GM reveal, View as, session end). Manual checks still open: a second signed-in player, ownership loss while editing, notes withdrawal, sync reconnect and date advancement |
| 10 Battle maps (VTT-lite) | [Plan 10](superpowers/plans/2026-12-15-plan-10-battle-maps.md): `packages/core` (battlemap), `packages/storage` (layout v4), `packages/ui` | implemented; GM-only, stored on this computer, not synced |

The desktop includes the [Character and Location updates](../apps/desktop/README.md#character-and-location-fields), including multiclass characters, galleries, stats, HP, inventory, relationships, custom statuses, ruler restrictions and map links. Existing worlds opt in per type. Map pins resolve public portraits and gallery images at the viewing date.

The public entity’s Yjs `map` root holds the image and tile hashes, settings, pins, regions, paths, labels and fog masks. Plan 7 sidecars round-trip those values. Plan 9’s protected `entity/<id>/gm` document holds secret features in its own `map` root. Recipient snapshots and lifted mask IDs live in the player's `known/<userId>` document under `maps`. Fog masks are visual only. Keep secret content out of the base image and public layers. Deploy server and clients together for validation and tile access.

Terrain v1 runs in a CPU worker. Preserve the v1 pipeline and fixed render hash when adding versions. The gzip asset contains little-endian 16-bit heights and a byte per cell for explicit biome paint. Climate, drainage and biome classifications are computed locally. Brush edits use the entity’s Yjs `strokes` array. After 32 new strokes local worlds fold them into the base. Synced worlds keep the original and the log (up to 16,384 strokes) and use a checkpoint asset only if its prefix digest still matches, so late concurrent edits survive. The biome table lives in world index metadata. Deploy clients and server together for the new validation rules.

The agreed order as of 2026-12-15 brings Phase 2 forward between Plans 6 and 7. Start with the map editor so generated terrain can use the same base layer, scale, grid and entity links. Keep existing plan numbers for the remaining work.

Tests at this point: core 370, storage 113, ai 88, server 105, sync-client 31 (`pnpm typecheck && pnpm test` from the root).

## Plan 5c — sync client

See [sessions](superpowers/specs/2026-12-15-sync-client-sessions-design.md) and [replication](superpowers/specs/2026-12-15-sync-client-replication-design.md). Each window signs in independently. Plan 6 supplies the OS keychain adapter and editor permissions. Surface rejection reasons and never automatically reattach a rejected cache. The 16 MiB binary asset route and WebSocket upgrades must work through the reverse proxy. Players can receive future dated values. Real spoilers belong in GM secrets.

## Plan 5d — packaging

See [self-hosting](self-hosting.md) for deployment, first-account setup and verification. Plan 6 should accept an optional `setupToken` for the first registration only. Caddy terminates TLS and forwards HTTP/1.1 and WebSocket upgrades to Node.

## How the work has been done (keep doing this)

1. **Brainstorm/design** with the user for anything with choices (`superpowers:brainstorming`); record decisions in the specs.
2. **Prototype first** in a scratch clone: write the real code and tests, run them until green and stable.
3. **Generate the plan document from the verified files** (new files in full, changes as unified diffs against `main`), then **replay it mechanically** on a fresh clone of `main` — every task must hit its stated test counts and produce identical files. Commit the plan to `main`.
4. **Execute subagent-driven** (`superpowers:subagent-driven-development`): one cheap agent (haiku) per task, extracting files from the task text by script; after each task, diff its files against the prototype/reference.
5. **Review once at the end** with a strong reviewer. For trust-boundary code (server, auth, sync, uploads) make it a security review that writes probes and attacks over real sockets. Fix with a mid-tier agent and a precise brief; re-review only security-critical fixes.
6. Note post-review changes in the plan's "Done when"/"Decisions" section, push, open a PR, merge when CI is green (the repo doesn't allow auto-merge).

Cost: the user is watching token use. Prefer fresh sessions over very long ones, one review round for low-risk plans, cheaper models for mechanical work, and few verification tool calls.

## Open items

- **No LICENSE yet** — the user should choose (e.g. MIT vs AGPL for a self-hosted server) before inviting contributors.
- Rich-text checks allow any element names / attribute keys: safe with TipTap's schema, but publishing (plan for §F) and any export that renders Y.Xml directly must sanitise.
- Known shortcuts (commented in code): server keeps each world's doc file open until shutdown; validation is O(document) per update (throttled, docs capped at 32 MB).
- Ownership transfer of a world isn't supported; kicking a member doesn't revoke shared multi-use invites (UI should offer it).
- "Undated but ordered" facts are deferred to the timeline view (phase 3).

## Local gotchas

- `cp` is aliased to prompt — use `command cp -f`.
- The session scratchpad can be wiped between days; rebuild references from the plan documents (they are exact).
- Hocuspocus 4: to make a client re-authenticate, close its **socket** (code 4205), not just the document; `beforeSync` runs before sync replies; `onChange` isn't awaited (wrap in try/catch).
- `pnpm test` from the root runs all packages under more load than a single package — check stability there.
- Commit messages end with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Secrets and reveals

Upgrade the sync server first. Update every GM client before enabling the folder mirror. Older clients may import a `:::secret` section as public text. Keep GM folders private. Type names, field labels and definitions remain public, including the GM-only flag.

Existing public pages stay public. New pages, file imports and kept NPCs start secret. **Reveal to everyone** publishes the page. Publish a GM field or selected GM prose separately. **View as** opens a read-only preview. Local worlds can preview a Viewer and publish to everyone.

In synced worlds, share an entity snapshot before sending its private fields to a player. Use **Update reveal** to refresh changed entity or field snapshots. Text is a one-time copy. Image permissions stay separate, so media can be unavailable. Player exports put snapshots in a write-only `:::known` block. Removing a reveal or making a page secret again cannot erase copies already delivered.

## Sessions, Run and Journal

Open **Sessions** in the navigator and choose **New session**. The Session type installs on first use, numbers itself as the highest live session plus one, and defaults the editable Real date to today. A session is public from the start: its body is the **Recap** and its GM section is **Prep**. **Run** (GM only) puts Prep on the left with its mentions beside it. Clicking a mention opens the page in a facing Spread, and Run stays in the left tab. Scratch holds table notes.

Press Ctrl+Shift+N while Run is open for **Quick NPC**. The NPC starts secret and is mentioned in Scratch by id; **Reveal to everyone** is one click. Names you type in Scratch become public text. **End session** asks for confirmation because Scratch is appended to the public Recap immediately and a heading is added to the **Journal**. Afterwards you may advance the campaign date, parsed with the world calendar. It must be later than the current date. Skipping or a date error never repeats Finish. Players with write access can edit the Journal; Viewers read it.
