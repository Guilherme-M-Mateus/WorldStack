# WorldStack Features — Design Spec

Date: 2026-12-14
Status: Approved in brainstorming
Builds on: [Foundation](2026-12-14-worldstack-foundation-design.md), [Visual design](2026-12-14-worldstack-visual-design.md)

## Audience

WorldStack is built first for **tabletop GMs** running campaigns, often with players who share the world. Novelists and hobby worldbuilders are served by the same tools (a "Chapter" type template covers manuscripts), but when priorities conflict, the GM at the table wins.

WorldStack is a world bible, **not a virtual tabletop**: no initiative trackers, dice, tokens, or battle maps.

## Build phases

Each phase ships as a usable release.

| Phase | Contents |
|---|---|
| **1. Core table** | Foundation (entities, types, sync, Markdown mirror, AI assistant), roles & secrets with per-player reveals (§A), sessions, run mode, party journal, player characters, private notes (§B) |
| **2. Maps** | Maps (§C), then the terrain generator (§D) |
| **3. Connections** | Fictional calendars & timelines, family trees, relationship graph (§E) |
| **4. Share & flavor** | Publish player wiki, languages, names (§F) |

---

## §A Roles, secrets & reveals (phase 1)

### Roles (replace the foundation's owner/editor/viewer)

| Role | Permissions |
|---|---|
| Owner | Everything, including members and deleting the world |
| GM | Read/write everything including secrets; reveal; assign characters to players |
| Player | Read public + own reveals; edit assigned entities; write the party journal; own private notes |
| Viewer | Read public content only |

### Doc layout

The server checks every doc request against role and doc name and refuses anything not listed for that role.

| Doc | Contains | Received by |
|---|---|---|
| `<world>/index` | Public types and entities | All members |
| `<world>/gm-index` | Secret entities and types | Owner, GM |
| `entity/<id>` | Public fields and body | All members |
| `entity/<id>/gm` | GM-only fields (FieldDef flag `gmOnly`) and secret body blocks | Owner, GM |
| `<world>/known/<userId>` | Content revealed to that player only | That player, owner, GM |
| `<world>/journal` | Party journal | All members; players, GMs and owner write |
| `<world>/notes/<userId>` | Private notes | That user; owner/GM only if the user enables "GM can read my notes" (default off) |
| `map/<id>/gm` | Secret map features and fog (§C) | Owner, GM |

### Reveals

- **To everyone:** the secret block, field, or map feature is moved from the GM doc into the public doc.
- **To specific players:** a snapshot copy is written into each selected player's `known` doc, anchored to the public block it follows, and rendered in place styled "Known to you".
- Snapshots do not follow later edits. If the GM edits a revealed secret, it shows "update reveal" to re-send.
- **Whole secret entity:** to everyone → moved from `gm-index` to `index`; to specific players → its index entry and public content are copied into their `known` docs.
- Public docs carry no markers, gaps, or metadata about secrets.
- **Reveals cannot be revoked.** Data already delivered to a player's machine stays there; un-revealing only hides it in the UI, and the UI says so.

### Player view

GMs can preview the world as any player or as a viewer. Publishing (§F) uses the same filter code.

### Local worlds & mirror

- Local worlds keep secrets and the preview toggle.
- Markdown mirror: in a GM's folder, secret body blocks are written as `:::secret` fenced blocks and GM-only fields under a `gm:` frontmatter key. A player's mirror only contains what that player has received.

---

## §B Sessions, journal & player characters (phase 1)

### Session type (built-in)

- Fields: session number, real date, in-world date (plain text until §E), attendees (links to player characters).
- Body: **Prep** (secret by default, stored in the GM doc) and **Recap** (public).
- **Appears in:** entities mentioned in sessions get a "Sessions" group in their Links panel, derived from backlinks grouped by type.

### Run mode

- Session view for play: prep on the left; every entity mentioned in prep listed on the right, opening in Spread mode on click.
- **Quick NPC:** one-keystroke create (name + type; name suggestion from §F once it exists). New entity is **secret by default**; one-click reveal.
- Scratch area for live notes; becomes the recap draft when the session ends.
- Ending a session adds a dated heading to the party journal and (after §E) can advance the in-world date.

### Party journal

One shared doc. Ending a session adds a heading ("Session 12 · 14 Dec") so entries group by session.

### Player characters

- GM sets **Played by** in the infobox → stored as `owners: [userId]` on the entity's index entry. The server allows owners to write that entity's public doc.
- A player's characters are pinned at the top of their navigator.
- Players never receive their character's GM doc.

### Private notes

Per-user doc with entity mentions; "GM can read my notes" setting, default off.

### Manuscripts

A "Chapter" type template (body + mentions + "appears in"). No dedicated manuscript system.

---

## §C Maps (phase 2)

### Map entity

Built-in "Map" type. Map data:
- **Base layer:** uploaded image (tiled on upload for large images) or generated terrain (§D).
- **Scale:** px → unit (miles, km, custom).
- **Grid overlay:** hex or square, size in map units, offset; toggleable; works on image maps too.

### Layers

| Layer | Behavior |
|---|---|
| Pins | Point linked to an entity; icon/colour from its type; click opens popover or Spread |
| Regions | Polygon linked to an entity; fill and border |
| Paths | Polyline; length readout; optional travel speed → journey time |
| Labels | Free text in Cinzel |
| Fog | GM-painted hidden areas |

- **Nested maps:** a pin can link to another Map; breadcrumbs show the path back.
- **Secrets:** any feature can be secret (stored in `map/<id>/gm`) and revealed per §A. Lifting fog over an area is a reveal to everyone or to specific players. Unrevealed features are absent in player view.

### Tech

- Leaflet with a flat pixel CRS; tiled base images.
- Features stored as GeoJSON-like geometry in a Yjs map.
- Mirror: `Map/<name>.md` for description/fields plus `<name>.map.json` sidecar for features.

**Out of scope:** hand-drawing maps (brushes, stamps). Users upload maps from other tools or generate terrain.

---

## §D Terrain generator (phase 2)

Original design (inspired by the general techniques of procedural map generators, focused on terrain, climate and biomes rather than politics). Runs in a Web Worker on the CPU.

### Pipeline

1. **Heightmap:** fractal noise shaped by a template — continent, archipelago, island chain, supercontinent, or **from sketch** (user paints rough land/sea). Ridged noise along random fault lines makes mountain ranges. Params: seed, size, roughness, sea level.
2. **Erosion (optional):** particle-based hydraulic erosion.
3. **Climate:** temperature from a user-set latitude range minus altitude lapse rate; prevailing winds by latitude band (overridable); moisture advected inland from oceans; orographic rain on windward slopes and rain shadows behind mountains.
4. **Water:** depression filling, downhill flow, flow accumulation weighted by rainfall → rivers (width by flow) and lakes in basins with enough inflow.
5. **Biomes:** temperature × precipitation lookup (Whittaker-style) plus glacier, alpine, wetland, beach. Biome table (names, colours, thresholds) editable per world.

### Rendering

- **Atlas** style (parchment tones, hillshade, inked coasts and rivers, matching the Codex UI) and **Natural** style (muted satellite-like). Soft biome edges.
- Hex/square grid overlay from §C; hovering a cell shows biome, elevation, temperature, rainfall.

### Editing

- Brushes: raise, lower, smooth, flatten, roughen. Height + hillshade update live; climate, rivers and biomes recompute on stroke end.
- Biome override painting.
- Global temperature and humidity offsets.
- **Promote to feature:** a generated river or lake becomes a named Path/Region linked to an entity.

### Storage & collaboration

- Base heightmap: compressed 16-bit binary asset, content-addressed (not a CRDT).
- Brush strokes: Yjs array of stroke operations replayed over the base; concurrent sculpting merges. Strokes are periodically compacted into a new base.
- Derived layers (climate, rivers, biomes) are never stored; recomputed locally and cached.
- **Determinism is required:** same seed + params + strokes + generator version ⇒ identical output on every machine. No GPU in generation. Each map records its generator version; old versions are kept so existing maps don't change on update.

### Targets & tests

- 2048×1024 full generation ≈ 5 s on mid-range hardware. Larger maps may need a WASM port later.
- Tests: output hash stable for fixed inputs; rivers always descend and end in sea or lake; biome table covers all temperature/precipitation combinations; stroke replay order-independent of client.

**Out of scope:** political layer (states, cultures, cities, roads); planet-wrapping worlds.

---

## §E Calendars, timelines, family trees, graph (phase 3)

### Calendars

- Multiple calendars per world, stored in the world index.
- Definition: months (name, days), weekdays, leap rules ("every N years add a day to month M"), eras (name, start, counting direction), optional moons (cycle length, offset).
- Dates are stored as an **absolute day number** + display calendar; conversion via each calendar's epoch offset.
- `date` field kind becomes a real date: `{ day, precision: year|month|day, circa, calendarId }`; ranges for start/end. Existing text dates are parsed where possible; the rest are kept and flagged "needs attention".
- **Current in-world date** per world, set by the GM; ending a session can advance it.

### Timelines

- Shows entities with date or date-range fields; events as points, lifespans as bars.
- Lanes by type, tag, or linked entity.
- Zoom from millennia to days; "now" marker at the current in-world date.
- Secret events follow §A.

### Family trees

- Character template gains **relation fields** (parents, children, spouses). Inverse sides are maintained by `core` (both entities are edited; in synced worlds the two edits may arrive moments apart).
- View: root person, N generations up/down; multiple spouses, unknown parents, adoption.
- Secret parentage: a parent link may live in the GM doc; players see the public lineage until revealed.
- Layout via ELK.

### Relationship graph

- All entities and links rendered with Sigma.js (WebGL); field links solid, mentions dashed.
- Filter by type; focus an entity and expand N hops.
- New field kind **`relationship`**: list of `{ entity, label, note }`; labels shown on edges.

---

## §F Publish, languages & names (phase 4)

### Publish (player wiki)

- Static site in the Codex style: entity pages with infobox, client-side search, maps with pins, timelines, family trees, graph.
- Audience: **Public** (viewer), **As player X** (public + that player's reveals), or **GM edition** (everything; explicit confirmation with warning).
- Output: folder/zip for any static host, or hosted by the sync server at `/p/<world>` with optional password. Manual republish; optional auto-republish, **off by default**.
- The publisher reads only already-filtered data (same filter as server access control).
- **Canary test:** a unique marker in a GM doc must never appear in published output; the build fails if it does.
- PDF: print stylesheet on the published site; no separate PDF pipeline.

### Languages

- "Language" entity type with a language editor: phoneme inventory with weights, syllable patterns (`(C)V(C)` etc.), banned clusters, romanization rules.
- Word generator from the phonology; batch "words for: river, king, ash" fills the lexicon.
- Lexicon: word, meaning, part of speech, notes, etymology link; searchable both ways.
- Grammar is prose on the language page. **Out of scope:** grammar engine, translation.

### Names

- **Culture** links a Language to factions and locations.
- Name generation from user-provided example lists (character-level Markov model) or from the language's phonology.
- Name patterns per culture: `{given} {clan}`, `{given} of {place}`, patronymics.
- Quick NPC suggests names from the culture of the current location.
- AI can propose lexicon entries and names through the review queue.
