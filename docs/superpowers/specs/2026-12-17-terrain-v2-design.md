# Terrain v2: cell-based world generator

Replaces the raster terrain generator (v1, removed). It follows the approach of Azgaar's Fantasy-Map-Generator (MIT; algorithms ported and credited in `packages/core/src/world/NOTICE`) and the rules of physical geography. Everything renders as vectors, so the map stays sharp at any zoom.

## Decisions

| Topic | Decision |
|---|---|
| Old v1 maps | Generator and renderer removed. v1 data still validates (the sync server rechecks whole documents, so rejecting it would lock old maps); the UI ignores it, shows "Generate world", and generating replaces it. |
| Geometry | Jittered points → Delaunay/Voronoi cells (`d3-delaunay`). 10k / 20k / 40k cells on a fixed 2048 × 1024 canvas. |
| Stored | Params + a gzip asset of per-cell heights (like v1's height asset), so every machine sees identical land. Climate, water, biomes, stats, landmarks and decoration are derived, never stored. |
| Editing | Region tools on cells: Raise, Lower, Land, Water, Biome, Clear biome. Ops in the existing `strokes` Yjs array, replayed over the base. Edits queue while a recompute runs. |
| Claims | Time-aware map features `claim:<uuid>`: an entity (faction/person), a set of cells, colour, optional from/to. Secret claims live in the GM doc like other features. |
| Defaults | 20k cells, latitudes 60°N–10°N (a mid-latitude region: temperate forest, steppe, desert to the south, taiga to the north). |
| Promote | River → path shape; lake or landmark → pin; linked to an entity. |
| Assets | CC0 only: Kenney Cartography Pack (ink icons, parchment), ambientCG colour maps (ground textures, reduced to grayscale detail tiles tinted per biome). Missing icons are drawn for this project in the same ink style. |

## Pipeline (core, Web Worker, deterministic)

1. **Grid.** Seeded integer PRNG, jittered square grid of points, Delaunay → neighbours (CSR), Voronoi polygons, cell area, border flag.
2. **Land shape.** Template op lists in the FMG style (Hill, Pit, Range, Trough, Strait, Mask, Smooth, Add, Multiply): Continents, Archipelago, Pangea, Mediterranean, Peninsula, Isthmus, Volcanic islands, Fractured.
3. **Plates.** 8–14 plates flood-filled from seeds, each continental/oceanic with a drift vector. Boundary type from relative motion:
   - continent–continent convergence → high range inland plus a foreland basin
   - ocean–continent → coastal range plus a volcanic arc 150–300 km inland
   - ocean–ocean → curved island arc
   - divergent on land → rift valley with lakes
   - transform → little relief

   Uplift falls off as `exp(-(d/L)²)`. Arc cells are flagged for volcanoes.
4. **Erosion.** A few deterministic passes of stream-power incision (`K·A^0.45·S`) and hillslope diffusion, with slopes capped near 35°.
5. **Features.** Ocean flood from the border, lakes in closed depressions, islands. Shelf, slope and abyss depth bands.
6. **Temperature.** `T = -20 + 47·cos(lat)^1.3 − 6.5·h_km + offset`, pulled toward the sea temperature by distance from the coast. Seasonal amplitude grows with continentality.
7. **Wind & rain.** Wind bands by latitude: trades 0–30°, westerlies 30–60°, polar easterlies, mirrored south. Moisture advects cell by cell downwind from the sea:
   - zonal base rain (wet ITCZ, dry ~25°, wet storm track ~55°)
   - orographic lift on upslopes
   - rain shadow behind ranges higher than 1000 m
   - continental decay `exp(-d/1500 km)`
   - cold-current west-coast deserts at 10–30°
8. **Water.** Priority-flood fill; drainage to the lowest neighbour. Runoff by Turc (`L = 300+25T+0.05T³`) accumulated downstream.
   - **Lakes:** a lake whose inflow exceeds evaporation spills through its outlet; otherwise it is endorheic and becomes a salt lake, or a salt flat when arid.
   - **Rivers:** a cell with `Q ≥ Q_min` is a river. Each river carries a Strahler order and a width of `4·Q^0.5`, and meanders on low slopes. Deltas form at low-gradient mouths with large Q.
9. **Biomes.** Köppen aridity plus Whittaker-style classes, then terrain overrides:
   - **Forests:** tropical rainforest, tropical dry forest, cloud forest, temperate deciduous, temperate coniferous, temperate rainforest, boreal taiga, mediterranean scrub, mangrove.
   - **Grass and dry lands:** savanna, grassland/steppe, hot desert, cold desert, dunes, salt flat.
   - **Cold:** tundra, alpine, glacier, polar desert.
   - **Water and coast:** wetland, bog, beach, rocky coast.
   - **Height classes:** mountain and hill from Kapos classes (elevation plus local relief). The treeline is solved from temperature.
10. **Stats 1–10 per cell:**
    - **Rainfall:** `1+9·√(P/4000)`.
    - **Humidity:** RH proxy from the aridity index, plus coast, wetland and fog bonuses.
    - **Fertility:** base 3, adjusted for floodplain, volcanic soil, loess, climate, leaching, podzol, cold, aridity, salt, slope and altitude.
    - **Fauna diversity:** Miami-model NPP × latitude gradient × habitat heterogeneity, reduced on islands and at altitude.

    Region averages are shown on hover.
11. **Landmarks (rare).** Candidate cells come from the conditions below. Selection is seeded, capped at about 1 per 2,500 cells, with a minimum spacing. Each gets a generated name and a one-line description.

    | Landmark | Condition |
    |---|---|
    | Volcano | arc or hotspot |
    | Crater lake | volcano in a humid climate |
    | Waterfall | knickpoint more than 50 m on a river |
    | Canyon | arid plateau crossed by a big river |
    | Geyser field | near a volcano with groundwater |
    | Karst sinkhole | humid lowland limestone proxy |
    | Giant tree | fog-belt or rainforest |
    | Natural arch | semi-arid plateau |
    | Fjord | glaciated mountainous coast above 50° |
    | Salt flat | arid closed basin |
    | Oasis | desert with water |
    | Atoll | tropical, from subsided volcanic islands |
12. **Decoration.** Icons are placed from seeded jitter over cells, with density and icon set chosen per biome:
    - mountains and hills on relief cells, scaled by height
    - tree kinds per forest type
    - cacti, dunes or reeds where those biomes call for them
    - rocks on rocky ground

## Rendering (UI)

- **Overlay.** A Leaflet `svgOverlay` with viewBox `0 0 2048 1024`. The worker builds path strings and the main thread inserts them.
- **Layers, bottom to top:**
  - ocean depth bands and coast ripple lines
  - biome regions: same-biome cells merged and Chaikin-smoothed, filled with colour × texture pattern
  - elevation shading bands
  - lakes
  - tapered, meandering rivers
  - coastline ink
  - decoration icons (`<use>` of `<symbol>`s)
  - landmarks
  - claims: fill, plus a border along the edges between cells with different owners
  - hover outline
- **Styles.** Atlas (parchment overlay, ink) and Natural (no parchment).
- **Hover.** Shows biome, elevation, temperature, rainfall, the four stats, river or lake name, and landmark.
- **Panels.** Generate (template, cells, seed, sea level, latitudes, climate offsets), Tools (region tools, claims, promote river/lake/landmark), Claims list at the viewing date.

## Data shapes

```ts
type WorldBase = { kind: 'world'; version: 2; seed: number; cells: 10000|20000|40000;
  template: Template; sea: number; north: number; south: number; hash: string };
type Edit = { tool: 'Raise'|'Lower'|'Land'|'Water'|'Biome'|'Clear biome'; cells: number[]; biome?: number };
type MapClaim = { type: 'Claim'; entityId: string; cells: number[]; color: string; from?: Bound; to?: Bound };
```

Validation is strict (exact keys, integer ranges, cell ids below the base's cell count, ≤ 4096 cells per edit, ≤ 40 000 per claim).

## Removed

`terrain-v1.ts`, raster brushes, stroke checkpoints and compaction, wind override, the sketch template, the editable biome threshold table. Biomes come from rules now, and colours are fixed per style.

## Tests

- **Core:**
  - same inputs give the same heights hash
  - rivers strictly descend and end in sea or lake
  - every land cell gets a biome
  - stats stay within 1–10
  - endorheic lakes appear only where evaporation exceeds inflow
  - landmark counts stay under the cap
  - edit replay is deterministic
  - claim validation
  - mirror sidecar round-trip
- **UI:** typecheck, the desktop e2e terrain flow, and a manual visual check.
