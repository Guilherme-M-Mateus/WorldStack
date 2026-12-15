# Handoff: implement Plan 10 (battle maps)

You are implementing GM-only battle maps for WorldStack, a Tauri + React worldbuilding app for tabletop GMs. The plan is written and approved. Your job is to execute it, task by task, and open a PR.

## Start here

1. Read [`AGENTS.md`](../AGENTS.md) (working style) and [`docs/HANDOFF.md`](HANDOFF.md) (project state and conventions).
2. Read the plan: [`docs/superpowers/plans/2026-12-15-plan-10-battle-maps.md`](superpowers/plans/2026-12-15-plan-10-battle-maps.md). It has the full code for every task.
3. For background only: [Plan 8 design](superpowers/specs/2026-12-15-plan-8-ai-assistant-design.md), which explains why battle maps exist (Plan 8c will place AI-built encounters on them).
4. Look at `packages/ui/src/atlas.tsx` before Task 4. The battle map view follows its Leaflet setup.

## Branch

```bash
git fetch origin
git switch -c feat/plan-10-battle-maps feat/plan-8-ai
```

`feat/plan-8-ai` holds the Plan 8 design and this plan; it is based on `main`. If it has been merged by the time you start, branch from `main` instead.

## What to build

Seven tasks, in order, each ending in a commit:

1. `packages/core/src/battlemap.ts`: types and validation
2. Grid snapping (square and pointy-top hex) and the grid outline path
3. `packages/storage`: layout v4 `battlemaps` table and `listBattleMaps` / `saveBattleMap` / `deleteBattleMap`
4. `packages/ui/src/battlemap.tsx`: the Leaflet view with grid controls, tokens and tags
5. `packages/ui/src/workspace.tsx`: navigator section, "New battle map" panel, canvas switch
6. Playwright steps in `apps/desktop/test/editor.spec.ts`
7. README, HANDOFF row, `graphify update .`

The Task 1–2 code and tests were already run once outside the repo: 8 tests pass and strict `tsc` is clean. Tasks 3–7 have not been run.

## Decisions you must not change

- **GM screen only, stored on this computer only.** Battle maps are rows in `world.sqlite`, not Yjs documents. Never replicate them, never write them to the Markdown mirror, never add a server route for them.
- **Never call `#notify` for battle maps.** The sync client schedules a full sync on any store notification without an update (`packages/sync-client/src/sync.ts:35-45`). The workspace keeps the list in React state instead.
- **Do not change `syncAssets`.** Battle-map images are uploaded with other assets when a GM syncs. The server only gives an asset to players when a public document references it, so players can't fetch them. The README text in Task 7 says this.
- **Out of scope:** fog of war, initiative, dice, player view, live sync, stat-block lookup. Token `ref.kind === 'statblock'` is only stored and labelled; Plan 8b/8c fills it in.
- `listBattleMaps()` and the `tags` field are the interface Plan 8c will use. Keep their shape.

## Commands

```bash
pnpm install
pnpm typecheck && pnpm test                    # all unit suites
pnpm --filter @worldstack/core exec vitest run test/battlemap.test.ts
pnpm --filter @worldstack/storage exec vitest run test/battlemaps.test.ts
pnpm --filter @worldstack/desktop e2e          # builds, then runs Playwright
```

Unit test counts before this work: core 342, storage 101, server 104, sync-client 29.

## Conventions

- Smallest complete change; follow the surrounding code's style (see `AGENTS.md`, "Ponytail").
- Commit messages end with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- Don't push to `main`. Open a PR from `feat/plan-10-battle-maps` to `main` when all seven tasks pass.

## Where the plan may need adjusting

These were written without running them. Fix them in place and mention it in the PR:

- **Task 3:** whether `WorldStore.restoreSnapshot` accepts the target folder used in the snapshot test.
- **Task 4:** Leaflet event handling on SVG tokens. A token drag must not pan the map, and clicking the background must only place a token while **Place token** is on. Check both by hand in Task 5 step 6.
- **Task 5:** the names `ctx` and `panel` in `workspace.tsx`, and whether the panel container needs `'New battle map'` added to a list of known panels.
- **Task 6:** whether `click('Dockside')` matches more than one element.

## Done means

- All unit suites, typecheck and the desktop e2e pass.
- Manual check from Task 5 step 6 done: hex grid, two tokens, drag one, reopen the world, tokens still in place.
- README and `docs/HANDOFF.md` updated, PR open, with any deviations from the plan listed in its description.
