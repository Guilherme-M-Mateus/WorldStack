# Handoff: implement Plan 8 (AI assistant)

You are implementing the AI assistant for WorldStack, a Tauri + React worldbuilding app for tabletop GMs. It comes in three plans, built in order, each its own branch and PR. All three plans are written and approved, with full code for every task.

| Order | Plan | What it delivers |
|---|---|---|
| 1 | [8a AI core](superpowers/plans/2026-12-15-plan-8a-ai-core.md) | New `packages/ai`: Anthropic and OpenAI-compatible providers, keys in the OS keychain (Rust), tool loop, world tools, proposals the GM reviews, chat panel (Ctrl+Space), localhost MCP server |
| 2 | [8b Rules knowledge base](superpowers/plans/2026-12-15-plan-8b-rules-knowledge-base.md) | Open5e download into a shared local `rules.sqlite`, per-book toggles with licences, rules tools with citations, "Not RAW" answers |
| 3 | [8c Table assistant](superpowers/plans/2026-12-15-plan-8c-table-assistant.md) | Create mode: encounter cards balanced by the SRD 5.2 XP budget and placed on battle maps, NPC cards, fairness checks, variety from code-drawn seeds and history |

## Start here

1. Read [`AGENTS.md`](../AGENTS.md) and [`docs/HANDOFF.md`](HANDOFF.md).
2. Read the [Plan 8 design](superpowers/specs/2026-12-15-plan-8-ai-assistant-design.md), then the plan you are implementing. Each plan's "Decisions" section lists where it departs from the design; follow the plan.
3. Before 8a Task 14, read `packages/ui/src/workspace.tsx` (panels, navigator header, the `ctx` object) and `packages/ui/src/battlemap.tsx`.

## Branches

Plan 10 (battle maps) is in PR #10 and Plan 8c builds on it. The plan documents live on `feat/plan-8-ai` (docs only, based on `main` plus the Plan 8 design).

```bash
git fetch origin
# If PR #10 is merged:
git switch -c feat/plan-8a-ai-core origin/main
# If it is not merged yet:
git switch -c feat/plan-8a-ai-core origin/feat/plan-10-battle-maps
git merge feat/plan-8-ai   # brings in the plan documents; no conflicts expected
```

Open a PR for 8a, then branch `feat/plan-8b-rules` from `feat/plan-8a-ai-core`, and `feat/plan-8c-table` from 8b. Don't push to `main`.

## What was already verified

The plans' TypeScript was assembled in a scratch copy of the repo (on top of Plan 10) and run before handoff:

- All `packages/ai` unit tests from 8a, 8b and 8c pass (41 tests in 10 files), and the package typechecks under the repo's strict settings.
- The storage change (layout v5 `local` table) passes the whole storage suite (106 tests), including the `time.test.ts` rollback fix in 8a Task 6.
- `assistant.tsx` (8a), `rules.tsx` (8b) and `table.tsx` (8c) typecheck against the real workspace types.
- The Rust from 8a and 8b (`ai.rs`, `mcp.rs`, `open5e.rs`, the `storage.rs` and `main.rs` changes, `tiny_http`) passes `cargo check`.

Not verified: the UI wiring steps written as prose (workspace changes, 8b's citation chips inside `assistant.tsx`, 8c's Create mode inside `assistant.tsx`), the Playwright steps, live calls to Anthropic, Ollama and Open5e, and the MCP server with a real client. Expect small fixes there.

## Decisions you must not change

- **API keys never enter the webview.** Rust stores `{kind, base, key}` in the keychain, adds the auth header, and picks the request path. A key is bound to its provider and endpoint.
- **Anthropic requests:** `anthropic-version: 2026-10-21`, no `temperature`/`top_p`/`top_k` (that version rejects them), `output_config.effort` per task, default model `claude-opus-5-5`, assistant turns replayed with their exact content blocks (thinking blocks and signatures), append-only history, `fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta, no forced `tool_choice`.
- **The AI never writes directly.** World changes go through proposals (accepted by a GM) or an explicit **Keep**. Only users who can edit the world get the `propose_*` tools.
- **Local-only data:** proposals, generation history, the party and battle maps live in `world.sqlite` on this computer. Never call `WorldStore#notify` for them (the sync client schedules a full sync on any notification without an update).
- **MCP:** `127.0.0.1` only, bearer token, requests with an `Origin` header refused, off by default per world.
- **Rules:** one shared `rules.sqlite` in app data under the storage key `app/rules.sqlite`; the Open5e fetch command only reaches `https://api.open5e.com/v2/<endpoint>/?<query>`; only SRD 5.2 is enabled after the first download; every rules claim is cited, and anything the enabled books don't cover is labelled **Not RAW**.
- **Encounter math is code** (`rateEncounter`, SRD 5.2 budget, bands `[low/2, low]` low, `(low, moderate]` moderate, `(moderate, high]` high). The model explains; it does not judge difficulty itself.
- **Kept NPCs are visible to players in a synced world** until Plan 9 adds secrets; Keep asks first. Encounters are saved as battle-map copies, never as entities.

## Commands

```bash
pnpm install
pnpm typecheck && pnpm test
pnpm --filter @worldstack/ai test
cd apps/desktop/src-tauri && cargo check
pnpm --filter @worldstack/desktop e2e
```

## Where to expect adjustments

- **8a Task 14:** the exact places in `workspace.tsx` for the panel toggle, Ctrl+Space and the Assistant settings panel.
- **8b Task 1:** whether the desktop `exec` runs several statements at once (split the schema if not).
- **8b Task 3:** whether Open5e's `rules` endpoint filters by `document__key`; the page size (`limit=200` is safe).
- **8b Task 8 and 8c Task 7:** the Playwright fakes for the rules database and provider.
- Before release: check the SRD 5.1 and 5.2 attribution text and the XP budget table against the SRD PDFs, and have the OGL 1.0a handling reviewed.

## Conventions

- Smallest complete change; follow the surrounding code (see `AGENTS.md`).
- Commit messages end with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- After code changes, run `graphify update .` if it is installed.

## Done means, per plan

- `pnpm typecheck && pnpm test`, `cargo check` and the desktop e2e pass.
- The plan's manual check is done in the running desktop app (each plan's UI task lists it).
- README and `docs/HANDOFF.md` updated, PR open, deviations from the plan listed in the PR description.
