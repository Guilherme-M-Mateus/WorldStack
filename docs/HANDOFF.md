# WorldStack — Handoff for the next session

Read this first. It records what the repo doesn't: where the work stands, how it has been done, and what's open. Everything else is in `docs/superpowers/specs/` (what to build) and `docs/superpowers/plans/` (how each piece was built).

## What WorldStack is

An open-source worldbuilding suite for tabletop GMs: a Tauri + React desktop app, local-first with optional live sync to a self-hosted server, user-defined entity types, in-world time (custom calendars, dated facts, a time slider), GM secrets with per-player reveals, an AI assistant that only proposes edits, and later maps, a terrain generator, timelines, family trees, publishing and languages.

- Specs: `foundation-design.md` (architecture, storage, sync, data safety), `features-design.md` (§T in-world time, §A roles/secrets, §B sessions, §C–§F later modules), `visual-design.md` (Illuminated Codex look).

## Where it stands (2026-12-15)

| Plan | Package | State |
|---|---|---|
| 1 Scaffold + core data model | `packages/core` | merged |
| 2 Storage (SQLite, search, trash, snapshots) | `packages/storage` | merged |
| 3 Calendars and dates | `packages/core` | merged |
| 4 Dated facts (timelines, existence, anchors) | `packages/core`, `packages/storage` | merged |
| 5a Server foundation (accounts, invites, roles) | `apps/server` | merged |
| 5b Sync (Hocuspocus, access, validation) | `apps/server`, `packages/core` | merged in PR #6 |
| **5c Sync client** | `packages/sync-client` (new) | 5c.1 prototype verified, implementation pending |
| 5d Packaging (entry point, Docker, Caddy) | `apps/server` | not written |
| 6 UI + desktop shell (with the time slider) | `packages/ui`, `apps/desktop` | not written |
| 7 Markdown mirror · 8 AI · 9 Table features (secrets UI, sessions, journal) | | not written |

Tests at this point: core 307, storage 89, server 104 (`pnpm typecheck && pnpm test` from the root).

## Plan 5c — sync client (next)

[5c.1 sessions](superpowers/specs/2026-12-15-sync-client-sessions-design.md). The [verified plan](superpowers/plans/2026-12-15-plan-5c1-sessions.md) reproduces the prototype on local branch `codex/5c1-session-prototype` (15 new tests). Next, implement and review the plan. Each window signs in independently. Uncertain rotation requires sign-in again while local editing continues.

Full scope:
- `packages/sync-client`: attach Hocuspocus providers to a local `WorldStore`'s docs over **one** socket per server per desktop window; map local doc names (`index`, `entity/<id>`) to server names (`<world>/index`, `<world>/entity/<id>`, …).
- Access-token refresh (tokens rotate; a reused refresh token outside a 30 s grace window revokes every session) and reconnects.
- **Put online:** `POST /api/worlds { id, name }` then upload all docs; on 409 `code: "world_id_taken"` re-key the world (new id) and retry. **Make local copy:** download into a new world with a new id (`forkWorld`).
- **Assets over HTTP** — new server routes (trust boundary: needs a security review). Assets are content-addressed by sha256.
- On a stateless `{"type":"rejected","reason"}` from the server: **stop and tell the user; never auto-reattach** (the server closes that document; reattaching would loop).
- Register's invite response is nested: `joined: { worldId, role }`.
- Players only *see* the world up to the campaign date (UI rule; future values do reach their devices — real spoilers go in GM secrets).

## Plan 5d — packaging (after 5c)

Entry point + env config (`PUBLIC_URL`, `DATA_DIR`, port), build (TS sources use `.js` import specifiers; there is no build step yet), Dockerfile, `docker-compose.yml` with Caddy (TLS, **per-IP rate limiting**), **`ADMIN_SETUP_TOKEN`** so a stranger can't claim admin on a fresh server, container smoke test. Docker is installed on this machine. If the listener uses HTTP/2, re-check the server's "JSON only when a body is present" rule.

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
