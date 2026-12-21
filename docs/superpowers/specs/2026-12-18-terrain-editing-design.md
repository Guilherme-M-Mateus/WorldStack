# Terrain editing, custom generation and planes (2026-12-18)

Builds on terrain v2 (2026-12-17-terrain-v2-design.md). Core is implemented in `packages/core`; this file is the
contract for the UI (`packages/ui`) and the assistant tools (`packages/ai`).

## Stored data (entity doc of a map)

| Where | Value | Validator |
|---|---|---|
| `map.base` | `TerrainBase`, now with optional `shape: { peaks 25–300, rough 0–100, erosion 0–300 }` (generation only, baked into the heights asset) | `C.isTerrain`, `C.isShape` |
| `map.climate` | unchanged `{ temperature, humidity }` | `C.isClimate` |
| `map.plane` (new, optional) | `C.Plane` — name, sea/lake names and colours, river colour, seasons/rivers/landmarks %, built-in biome `looks` (rename/recolour), `custom` biomes (≤ 32) | `C.isPlane` |
| `strokes` array | `C.Edit[]`, replayed in order | `C.isEdit` |

Missing `plane` means `C.defaultPlane`. `C.planePresets` holds Material, Feywild, Shadowfell, Plane of Fire,
Astral plane (`{ plane, climate, template?, sea?, shape? }`; the generation hints apply only to a new world).

## Edits (`C.edits`)

Each edit has `cells` (≤ 4096; split bigger selections into several edits) and maybe one extra key:

| Tool | Extra | Effect |
|---|---|---|
| Raise / Lower | – | ±250 m |
| Land / Water | – | at least 20 m / at most −20 m |
| Height | `value` −11000…9000 | set elevation (m) |
| Temperature | `value` −60…60 | add °C locally |
| Rainfall | `value` −100…900 | change precipitation by value % |
| Biome | `biome` id | paint; ids ≥ `biomes.length` are the plane's custom biomes (`biomes.length + k`) |
| Clear biome | – | back to natural |
| River | – | `cells` is an ordered source→mouth path of neighbouring cells (≥ 2); use `linePath` between sampled points |
| No river | – | no river may form in these cells |
| Landmark | `landmark: { name ≤ 80, text ≤ 400, icon: one of C.sprites }` | exactly one cell; replaces any landmark there |
| Remove landmark | – | removes landmarks in these cells (move = Remove + Landmark) |

## Core API (`@worldstack/core/geo`)

- `derive(params, heights, edits, climate, grid?, plane?)` → `World`, now with `table` (biomes as this map shows them:
  built-ins with looks, then custom) and `plane`. Always use `w.table[w.biome[i]]` for names/colours, never `biomes`.
- `generateHeights(params)` honours `params.shape`.
- Selection helpers: `cellsNear(g, x, y, r)` (brush), `patch(w, i)` (fill: same biome on land, same lake, or ocean),
  `cellsInPolygon(g, [[x, y], …])` (lasso / map regions; world units W=2048 × H=1024), `linePath(g, a, b)`, `findCell`.
- `C.sprites`, `C.textures`, `C.biomes`, `C.planePresets`, `C.defaultPlane`, `C.defaultShape`, `C.customLimit`.

## UI (packages/ui)

1. Generate form: "Advanced" block with peaks / ruggedness / erosion sliders and a Plane preset select. Choosing a
   preset fills template, sea and shape when it has them; on create, also write `map.plane` and `map.climate`.
2. Terrain tools, two modes:
   - **Change biome** (simple): pick a biome (built-in names via table, custom ones, or "Natural" = Clear biome) and a
     selection method, then apply.
   - **Detailed**: all edit tools with their value inputs, plus Claim / Unclaim / Promote as today.
   - Selection methods for area tools: Brush (radius, today's behaviour), Fill (click → `patch`), Lasso (drag a
     freehand outline → `cellsInPolygon`), Region (choose a polygon region/territory feature on this map → its
     points × W/H → `cellsInPolygon`). River draws a path; Landmark places/edits one landmark (click an existing
     landmark to rename / change icon / delete / move).
3. World rules panel (plane editor): preset picker, name, sea/lake names and colours, river colour, seasons, rivers,
   landmarks; table of built-in biomes with rename + colour; custom biome list (add/remove/edit name, colour, texture,
   density, icons with weights from `C.sprites`, temp/rain/height ranges, replaces). Writes `map.plane` only when
   `C.isPlane` passes.
4. The rendered world uses the plane's sea, lake and river colours; hover text uses table names and the plane's sea
   / lake names and shows the seasonal temperature range.

## Assistant (packages/ai)

- `terrainOf` returns `plane` too; `terrainWorld` passes it to `derive`.
- `propose_terrain`: `generate` takes `peaks`, `rough`, `erosion` and an optional `plane` (preset name or full plane);
  a top-level `plane` sets or replaces the plane on an existing map; `edits` take every tool above and one area
  each: `{ x, y, radius }`, `{ fill: [x, y] }`, `{ polygon: [[x, y], …] }` (fractions) or `{ region: key }` (a region
  or territory key from read_map). Biome names resolve against the map's table, so custom biomes work by name.
- Change sets carry `plane` on the map op; the engine writes `map.plane`, shown in the review diff.
- `read_map` / `inspect` report the plane name, custom biome names, and use table names.
