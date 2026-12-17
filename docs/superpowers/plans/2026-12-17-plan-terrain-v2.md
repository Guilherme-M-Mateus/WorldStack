# Plan: terrain v2

Spec: `docs/superpowers/specs/2026-12-17-terrain-v2-design.md`. Code lives in `packages/core/src/geo/` (pure, worker-safe) and `packages/ui/src/terrain.tsx`.

| # | Files | Owner | Contract |
|---|---|---|---|
| 0 | `geo/types.ts`, `geo/grid.ts`, `world-art/*` | lead | shared types, biome table, `rng`, `buildGrid`, `findCell`; CC0 sprites and textures |
| A | `geo/heightmap.ts` | agent | `templates`, `heightmap(g, seed, template, sea) → { h, plates }`, `plates(g, seed, h)` |
| B | `geo/climate.ts`, `geo/hydrology.ts` | agent | `oceanMask`, `latitudes`, `climate`, `erode`, `hydrology` |
| C | `geo/biomes.ts`, `geo/stats.ts`, `geo/landmarks.ts`, `geo/decor.ts` | agent | `classify`, `stats`, `landmarks`, `decorate`, each filling `World` fields |
| D | `geo/render.ts` | codex | `render(world) → Layers` (SVG strings), `outline(g, inside)` |
| E | `geo/index.ts`, `terrain.ts`, `maps.ts`, `doc-check.ts`, `mirror.ts`, `entity.ts` | lead | params, `generateHeights`, `derive`, edits, claims, validation, v1 removal |
| F | `ui/terrain.tsx`, `ui/terrain.worker.ts`, `ui/atlas.tsx`, CSS | lead | SVG overlay, generate form, region tools, claims, hover stats, landmarks |
| G | tests, e2e, visual check | lead | `pnpm -r typecheck`, `pnpm test`, desktop e2e, screenshots |

A–D run in parallel against the shared types. E starts after A–C land. F after E.
