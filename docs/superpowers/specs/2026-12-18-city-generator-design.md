# City generator (2026-12-18)

Builds on terrain v2 and terrain editing. A city is a map entity whose base is `kind: 'city'`. Its layout
(streets, wards, walls, buildings, docks) is **derived** from stored parameters, a stored site summary and an edit
log, exactly like terrain: nothing big is stored, every machine sees the same city.

Research behind the numbers: `docs/city-research.md` (support values, tiers, ports, walls, housing, morphology).

## Decisions (agreed with the user)

| Topic | Decision |
|---|---|
| Era | Slider: Ancient, Medieval, Renaissance, Early industrial. The catalog, walls, materials and naming change with era ("watch house" early, "police station" only industrial). |
| Look | Top-down vector footprints in the world map's ink/parchment style (and Natural). Every building is a polygon and is clickable. |
| Entities | Placing a city creates a **Location** entity (Population set, Maps → the city map) and a **city map** entity. The world-map pin links to the city map, so clicking it opens the city. |
| Notable buildings | Auto-created as Location entities (Region → the city's Location) with a pin on the city map, capped (default 24, Advanced 0–100). Any other building can be promoted later. |
| Image option | "Image" creates the same Location + map entities, and the map opens on the existing image upload screen. |
| Storage | `map.base = { kind: 'city', version: 1, seed }`, `map.city` = `CityParams`, `map.site` = `Site`, the `strokes` array holds `CityEdit`s (validated by base kind). |

## Creation flow (UI)

1. World map toolbar: **Place city**. The cursor becomes a pin; click a spot (Esc cancels).
2. Dialog: name, **Generate** or **Image**.
3. Generate → data form with **Basic** / **Advanced** tabs (below) and a live summary ("Town · 4,200 people · 3 gates · river port…"). The site is read from the world at the pin (terrain maps) or chosen in the form (image maps).
4. Create: one transaction per doc — Location entity, city map entity (`base`, `city`, `site`, `settings` with metres scale), world pin → city map, then the UI generates in a worker and auto-creates notable-building entities + their city-map pins + a `Building` edit fixing each one's kind (so regeneration keeps them in place).
5. The city map opens.

## Parameters

### Basic (`CityParams`)

| Field | Range | Meaning |
|---|---|---|
| `population` | 20 – 500 000 | people living in the settlement and its suburbs |
| `era` | `ancient` `medieval` `renaissance` `industrial` | catalog, walls, materials, density |
| `wealth` | 1–10 | average prosperity: house classes, materials, storeys, luxury trades |
| `economy` | each 0–10: `farming` `fishing` `mining` `crafts` `trade` `religion` `military` `government` `learning` | how much of each activity the city does; drives district shares, building multipliers and exports |
| `defense` | 0–10 | threat level: walls, towers, garrison |
| `layout` | `auto` `organic` `grid` `radial` `linear` `castrum` `terraced` | street pattern (auto picks from era, site and economy, see Layout) |
| `style` | `auto` or a material bias: `timber` `stone` `brick` `mudbrick` | building materials (auto: era × wealth × biome) |
| `notables` | 0–100 | max auto-created building entities |
| `overrides` | partial `CityPlan` | Advanced values; anything absent is derived |

### Advanced = the resolved `CityPlan`, each value overridable

`planCity(params, site) → CityPlan` is pure and fully derived; `overrides` replace any top-level value or any
`counts[kind]`. The Advanced tab shows every derived value next to an input; editing it writes the override, a
reset button removes it.

- `tier` (thorp, hamlet, village, small town, town, large town, city, large city, metropolis), `area` ha, `density`
  people/ha, `householdSize`, `households`. Area follows the settled-area scaling law `area_ha = k · pop^0.714`
  (k 0.12 default; ×0.85 walled-and-crowded, ×1.3 industrial or very rich), so bigger cities are denser.
- Defaults from the research: counts = population ÷ (support value ÷ economy multiplier); a fractional count is a
  seeded probability. Walls when pop ≥ ~2 500 and defence/wealth justify it (any size at defence ≥ 8, palisade for
  villages); gates 2–3 (≤ 3 000), 4 (≤ 10 000), 6–8 (≤ 30 000), 8–12 above; walled share of the settled area falls
  from 100 % (small) to ~40 % (large, old). Class shares bracket elite 1–3 %, wealthy 8–12 %, middling 30–40 %,
  poor 45–50 %, destitute 5–10 %, shifted by wealth.
- `classes`: shares of destitute / poor / middling / wealthy / noble (sum 1), from wealth and era
- `districts`: target area shares per ward kind (below)
- `counts`: number of buildings per catalog kind (support values × economy multipliers × era filter)
- `wall`: `{ kind: none | palisade | earthwork | stone | concentric | bastion, material, height m, towers, gates, enclose (share of the urban area inside the wall) }`
- `port`: `{ kind: none | landing | harbour | port | deepwater | naval, piers, quayM, shipyard: 0–3, lighthouse }`
- `exports`, `imports`: goods lists (catalog goods), from economy + site (fish only with water, ore only with relief…)
- `materials`: share per material for houses

## Catalog (`packages/core/src/city/catalog.ts`)

One table of building kinds, each:
`{ key, name (per era where it differs), category: house|commerce|craft|industry|food|civic|religious|security|military|entertainment|health|learning|port|farm|utility, eras, support (people per building) | rule, min population, districts (preferred ward kinds), size m² [min,max], storeys, notable, goods (sold/made), economy multipliers }`.

Rules beyond plain support values (from the research):
- Security: none under ~500 people; one watch house to ~5 000; then one per ~5 000 plus a central watch
  headquarters from ~20 000, district stations spread evenly over the urban area. Industrial era renames to police.
- Religion: chapel/shrine in every settlement; parish churches by support value; cathedral/great temple only for
  cities or a strong religion economy; monasteries outside or at the edge.
- Markets: a market square for any town; market halls, specialised markets (fish, cattle, grain) by size and economy.
- Entertainment and leisure is mandatory: taverns/inns by support value (inns weighted at gates and main roads),
  bathhouses, theatres/amphitheatres (era), arenas, gambling dens, brothels, parks/gardens, festival grounds,
  guildhalls; never zero for anything above a hamlet.
- Port facilities scale with port kind; shipyards need trade or military; lighthouse at the nearest headland.
- Food & utilities: mills (water mills on the river, windmills otherwise), granaries, wells/fountains/cisterns,
  aqueduct for large ancient/renaissance cities without a river.
- Health, learning, government: hospitals/almshouses, schools, university (large city or learning ≥ 7), town hall,
  courthouse, jail, palace/castle (government or military high, or a capital), barracks, armoury.

## Site (`map.site`)

A small summary, not geometry, so it works for terrain and image worlds and is editable in Advanced:

```ts
type Site = {
  elevation: number;            // m at the centre
  relief: 0 | 1 | 2;            // flat, hills, mountain (world relief class or chosen)
  slope: number;                // degrees 0..35, direction `downhill` (radians, 0 = east)
  downhill: number;
  roads?: { angle: number; kind: 'road' | 'track' }[];  // up to eight outward bearings, radians clockwise from east
  river?: { angle: number; width: number; offset: number };  // flow direction, metres wide, centre offset (-1..1 of city radius)
  coast?: { angle: number; offset: number; kind: 'sea' | 'lake' };  // direction to open water, shore offset
  biome: string;                // world biome name (materials, trees, fields)
  temp: number; rain: number; fertility: number;  // °C, mm, 1–10
};
```

`siteAt(world, x, y)` (core/geo) reads a terrain world at the pin: river through or next to the cell (flow
direction from the river's cell path, width from discharge), coast (direction to the nearest water neighbour),
relief, slope (height gradient), biome, climate and fertility. Image worlds: the form asks river (none / through /
along), coast (none / direction, sea or lake), terrain (flat / hills / mountain), biome.

`roadsAt(paths, x, y, width, height, radius)` converts fractional LineString vertices and pin coordinates
to map units before measuring distance and angle. For each path within the radius, it takes the first vertex
outside the circle in each direction from the closest approach. A terminating path contributes one arm.
Directions within 25° merge, keeping the first, up to eight roads. Coordinate-only paths default to `road`.
Supplied arms meet at the central square, with crossings and harbours taking precedence for the core location.
Each continues through the curtain to the canvas edge on its bearing. Tracks use narrower paving. Large cities
may add two minor approaches. Without bearings, the generator chooses its own approaches.

## Layout pipeline (`packages/core/src/city/`, Web Worker, deterministic)

Canvas: metres, square side `S` (≈ 2.6 × urban diameter, min 800 m) centred on the city, so farmland and roads show
around it. `generateCity(params, site, edits) → City`.

1. **Ground.** 128² raster: elevation = site elevation + relief noise (flat ±3 m, hills ±40 m, mountain ±180 m) +
   the site slope plane. River: a meandering band across the canvas at `angle`, passing `offset` from the centre,
   carved into the ground. Coast: a noisy shoreline perpendicular to `angle` at `offset`. Water mask + polygons.
2. **Core.** The centre point: the bridge site on a river, the harbour head on a coast, the local high point on
   hills/mountain (citadel/acropolis there), else the canvas centre.
3. **Ward seeds** by layout, then Voronoi (`d3-delaunay`) clipped to the canvas:
   - organic: jittered points, density falling with distance from the core
   - grid: rotated lattice aligned with the river/coast (or the main road), cells become rectangular blocks
   - radial: rings × spokes around the core
   - linear: points along a main road (or the river bank) — street villages
   - castrum: a grid inside a rectangular walled core, organic outside
   - terraced: seeds on elevation contours (mountain sites), streets follow contours with switchback links
   `auto`: linear under ~300 people or on a narrow valley; terraced on mountains; castrum for ancient military;
   grid for planned (industrial, or renaissance with government ≥ 6); radial for renaissance capitals; else organic.
4. **Urban extent.** Grow from the core over land cells, cheapest first (distance + slope + crossing water), until
   the plan area is reached. Water cells never become wards; a river splits the city into banks.
5. **Wall.** If the plan has one: the wall encloses the `enclose` share of the urban area around the core (oldest
   part); one outer hull spans both riverbanks and follows coastal inlets. Towers
   every 40–60 m (era) and at corners; bastion walls get angled bastions at corners. Gates where arterials cross.
   Suburbs grow outside along the roads.
6. **Streets.** Ward edges are streets. Without mapped bearings, arterials use weighted shortest paths (slope cost) from the core to the gates
   and on to the canvas edge (2–8 by size), widest class. Bridges where streets cross the river (by size). The core
   cell is the market square; one secondary square per ~10 000 people.
7. **Wards.** Every urban cell gets a ward kind from the plan's district shares by greedy scoring:
   `market` `craft` `industry` `docks` `temple` `citadel` `government` `rich` `middle` `poor` `slum` `park`
   `farm` `cemetery`. Wealth field: high ground, upstream, upwind (west), near core and waterfront are richer;
   industry (tanneries, dyers, butchers, smelters) goes downstream/downwind; slums outside the wall and by industry;
   docks on the shore; citadel on the high point; cemetery and farms at the fringe.
8. **Lots and buildings.** Each ward polygon is inset by half its street width plus a kerb and split recursively along its
   longest axis (jittered) until lots reach the ward's target lot size (poor small, rich large with courtyards and
   gardens). Buildings stand at the street edge of their lot. Lot size is tuned so house count ≈ households ÷
   households per building (tenements in dense, late cities). Catalog buildings are placed first into the lots of
   their preferred wards (merging lots to their size), spread evenly where the rule says so (stations, wells),
   then houses fill the rest by ward wealth. Material and storeys from era × wealth × biome × `style`.
9. **Port.** The docks neighbourhood anchors a strip of working shore. Reserve bridgeheads plus 1.5 bridge
   widths on either side and split the quay at road corridors. A real quay street separates the stone edge
   from the row of warehouses. River traffic uses the town bank, with barges upstream of the first bridge
   encountered from the sea and larger vessels downstream. `Port.piers` counts short jetties, at most three
   on a river and six on a coast. Coastal moles enclose a basin with offshore anchorage, slipways beyond
   the basin and a beacon on the mole head at major ports. Fishing landings have a beach and a single jetty.
10. **Countryside.** Strip fields and orchards on fertile land, pasture elsewhere, mills on the river, roads to the
    edge, cemetery and gallows outside the wall, trees from the biome.

`City` holds ground/water/river polygons, wards `{ polygon, kind, wealth }`, streets `{ points, width }`, bridges,
`wall { line, towers, gates }`, buildings `{ id, polygon, kind, material, storeys, wealth, name? }`, port features,
fields and trees, plus `stats` (counts per kind actually placed vs planned).

## Rendering

The worker returns SVG layer strings from `renderCity`. Static layers compose into an image with live hover
and selection outlines. Ground, hillshade and contours sit beneath fields, water, parks, trees and optional ward
tints. Seeded bends are sampled into street points before placing lots, so ink, picking and buffered footprint
checks use the same curves. Country roads narrow and fade at the edge of the map. Affluent blocks have
garden setbacks, trees, pavers and slate or tile roofs. Middle streets use cobbles. Poor blocks use earth
tones, dense irregular footprints, dirt roads and patched roofs. Walls carry gates, towers or projecting bastions.

The waterfront layer draws ashlar quays, planked piers, warehouses, cranes and slipways. Fishing landings have
beached boats and nets. River ports have barges. Coastal vessels vary by port and era, with naval vessels armed.
Deepwater and naval moles shelter the basin and carry a beacon at the head. Shallows and ripples follow the bank.
District and notable labels render last. Hover shows building kind, material, storeys, class, goods and ward wealth.

`cityTextureClasses` lists stable CSS hooks for terrain, vegetation, water, paving, roofs, masonry and harbour
details. `cityTextureDefs` builds metre-scale SVG patterns from inline WebP tiles. The UI and preview
share these definitions. Roof grain follows the longest edge in eight orientation buckets. Paving reuses
the street centreline, and textured faces reuse the colour geometry. Missing image patterns leave the base
palette visible. Field furrows and water ripples are vector patterns generated in core.

## Editing (`strokes` array of `CityEdit`, replayed in order, spatial so they survive regeneration)

| Op | Fields | Effect |
|---|---|---|
| Building | `at`, `kind?`, `material?`, `storeys?`, `name?` | change the building at a point (nearest lot if none) |
| Add | `polygon`, `kind`, `material?`, `storeys?` | new building, removes what it overlaps |
| Remove | `polygon` | removes buildings inside |
| Ward | `at`, `kind` | rezone a ward; its buildings regenerate for the new kind |
| Road | `points`, `width` | new street, cuts lots it crosses |
| Wall | `points` (closed) or `none` | replace the wall line |
| Tower / Gate | `at` | add a tower / gate on the wall |
| Remove feature | `at` | remove a tower, gate, bridge or pier |

Validation is strict like terrain edits (exact keys, finite coordinates inside the canvas, ≤ 512 points,
catalog kinds). Regenerating with new parameters keeps the log; edits whose point hits nothing are skipped and
counted in the tool panel.

Editor tools (city map): Select (info + edit form + Promote to entity), Rezone, Add building, Remove (brush or
lasso), Road, Wall (redraw, add tower/gate), and the data form (Basic/Advanced) with **Regenerate** (same seed or
new seed).

## Assistant (`packages/ai`)

- `read_city(map)`: params, resolved plan (tier, counts, districts, wall, port, goods), site, notable buildings
  with keys and positions, edit count.
- `propose_city`: `create` (world map id, `[x, y]` point, name, params) → Location + city map + pin, like the UI;
  `params` (basic values and/or overrides) on an existing city; `edits` (the ops above, coordinates as canvas
  fractions); `regenerate` (`seed`). Change sets get a `city` op previewed as a parameter diff and plan summary.

## Tests

- Core: plan is monotonic in population (more people → never fewer buildings of a kind), security/temple rules at
  100 / 5 000 / 100 000 people, overrides win, validation (params, site, edits) rejects bad input; generation is
  deterministic, no building in water or on a street, buildings don't overlap, wall closed when present, gates on
  arterials, house count within ±15 % of plan, river and coast respected, edits replay deterministically; mirror
  sidecar round-trip; doc-check accepts city maps.
- AI: tool schemas, change-set preview/apply for create, params and edits.
- UI: typecheck, desktop e2e "place city → generate → open → select building", manual visual check.
