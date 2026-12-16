# WorldStack Features — Design Spec

Date: 2026-12-14
Status: Approved in brainstorming. Revised 2026-12-14: in-world time (§T) added and moved into phase 1.
Builds on: [Foundation](2026-12-14-worldstack-foundation-design.md), [Visual design](2026-12-14-worldstack-visual-design.md)

## Audience

WorldStack is built first for **tabletop GMs** running campaigns, often with players who share the world. Novelists and hobby worldbuilders are served by the same tools (a "Chapter" type template covers manuscripts), but when priorities conflict, the GM at the table wins.

WorldStack is a world bible, **not a full virtual tabletop**: no initiative trackers, dice, fog of war or player-facing maps. Plan 10 adds GM-only battle maps with a grid and tokens so the AI can place encounters ([Plan 8](2026-12-15-plan-8-ai-assistant-design.md)).

## Build phases

**Build order revised 2026-12-15.** After the desktop editor (Plan 6), build interactive maps (§C, Plan 6.5a), then procedural terrain (§D, Plan 6.5b). Resume the core table with the Markdown mirror (Plan 7), AI (Plan 8) and table features (Plan 9). Connections and Share & flavor follow.

Each phase ships as a usable release. Phase numbers remain stable for cross-references. The rows below follow the [implementation roadmap](../../HANDOFF.md).

| Phase | Contents |
|---|---|
| **1. Core table · Plans 1–6** | Entities, types, storage, sync, role enforcement, desktop editor and in-world time (§T) |
| **2. Maps · Plans 6.5a–6.5b** | Interactive maps (§C), then the terrain generator (§D) |
| **1. Core table · Plans 7–9** | Markdown mirror including map sidecars, AI assistant, secrets and per-player reveals (§A), sessions, run mode, party journal, player characters and private notes (§B) |
| **3. Connections** | Timeline view, family trees, relationship graph (§E) — calendars and dated facts already exist from §T |
| **4. Share & flavor** | Publish player wiki, languages, names (§F) |

---

## §T In-world time (phase 1)

Any fact in a world can be true only between two in-world dates. Setting the **viewing date** (e.g. "Year 300, 1st of March") shows the world exactly as it was then: fields, existence, links and relationships, body text, maps, family trees, graph and search.

### Calendars and dates

Calendars are fully custom; nothing assumes Earth.

- **Structure:** any number of months of any length; weeks of any length or none; **intercalary days** between months (festivals, nameless days); leap rules ("every N years add a day to month M"); eras with names, start and counting direction ("Before the Sundering" counts down); any number of moons with their own cycle and offset; optional named hours.
- **Calendars without months** are valid ("Day 4,312 of the Long Night", "Cycle 12").
- **Several calendars per world**, stored in the world index, one of them the default; any date can be shown in any calendar.
- **Calendar editor** with a live preview, and starter templates to copy (Earth-like, 13 × 28 days, simple 360-day year) or a blank calendar.
- A **date** is `{ day, precision: 'year' | 'month' | 'day', circa }`, where `day` is an absolute day number shared by all calendars; calendars only format and parse. Dates of different precision compare by their first day ("Year 300" starts on day 1 of Year 300).
- **Natural input** in the world's calendar: `3 Ashmonth 412`, `Ashmonth 412`, `412`, `early 412`, `c. 400`, and relative input against the campaign date: `+3 days`, `-1 week`, `yesterday`. Partial input keeps its precision.
- The `date` field kind stores a real date (replaces plain text); existing text dates are parsed where possible, the rest kept and flagged "needs attention".
- **Campaign date:** the current in-world date of the campaign, set by the GM. Run mode has **Advance time** (`+2 days`, `+1 week`, to the next dawn); ending a session also advances it (see below).
- **Undated but ordered** (built with the Timeline view, phase 3): a fact may have no date but a position relative to events ("after the Flood, before the Siege"); it sorts correctly on the timeline and can be given a date later.

### Dated facts

A **bound** is either a date or an event anchor `{ event: entityId, edge: 'start' | 'end' }`, resolved through that Event's date or date range. A **range** is `{ from?: bound, to?: bound }`, from inclusive, to exclusive; a missing side is open. Facts without a range are timeless.

| Fact | How it is dated |
|---|---|
| Field value | Any field can hold either a plain value (timeless) or a timeline: a list of `{ range, value }`. No per-field setup is needed. |
| Existence | Entity meta has an optional `exists` range (born/founded → died/dissolved), mirrored in the index entry. An Event's `exists` range is when it happens (ongoing = no end); event anchors resolve through it. |
| Links and relationships | Through their field's timeline: e.g. `Faction` = `[Varn]` until 338, then `[Varn, Free Coast]`. One mechanism for all change over time. |
| Body text | Top-level blocks carry an optional range; outside it they are hidden at that date. |
| Map features | Pins, regions, paths, labels and fog carry an optional range; a map can switch base image per range (§C). |
| Secrets and reveals | Unaffected: knowledge (§A) and time are separate axes. |

- **Event anchors:** moving an Event's date moves every fact anchored to it. An Event's page lists every fact anchored to it ("Changes caused").
- **Conflicts:** overlapping ranges in one field's timeline, an unresolvable anchor (event deleted or undated), or a range whose end is before its start are kept and flagged "needs attention", never rejected, because moving an event can create them.
- An entity's type never changes over time; a village becoming a city is a field change.

### Viewing date and the time slider

- A global viewing date in the title bar, defaulting to the campaign date, with a slider and a date picker using the world's calendar.
- At the viewing date: field values resolve to the value whose range contains it; entities outside their `exists` range are hidden from lists and shown greyed on their own page ("died 401"); links, relationships, blocks and map features outside their range are hidden.
- Each dated field shows a small history marker that opens its full timeline.
- Search indexes facts as of the campaign date; backlinks span all time.

### Editing in time: no date forms

Dates come from context; the GM never fills in a start/end form to create or change something.

- **The selected date is "now".** Every default below uses the **viewing date** (the date selected on the slider), which itself defaults to the campaign date. Prepping history at Year 300 creates things in Year 300; during play the viewing date follows the campaign date, so things land on the current day. Advancing time moves the viewing date with the campaign date unless the GM has pinned it elsewhere. Every creation shows the date it used ("Created at 3 Ashmonth 412 · change") so an unexpected date is caught at once.
- **Creating never asks for dates.** New entities of the built-in **Event** type start at the viewing date with an open end ("Ongoing since …"). All other entities start timeless (no `exists` range) until a birth/founding date is added.
- **Quick capture (run mode):** Quick Event, Quick NPC and Quick Note are one line and one keystroke each (Quick Event `Ctrl+E`). They are stamped with the viewing date where dated (events) and linked to the current session. Quick NPCs are timeless and secret by default (§B).
- **Ending is one action:** anything ongoing (an event, an existence range, a dated value) has **End**, which closes it at the viewing date (editable) and optionally links the event that ended it ("ended by …"). Open-ended stays open until the story decides.
- **Typing in a field is a correction:** it edits the value in the range containing the viewing date and creates no history.
- **Record a change** (clock icon on a field, or `Alt+click`) closes the current value at the viewing date and starts the new value there. This is the only way a new dated value is created from the editor.
- **Quick Event is a moment:** a Quick Event (a tavern brawl) is a single moment at the viewing date, not an ongoing range; a regular Event (a war) is ongoing until ended.
- **Run mode suggests, never forces:** editing a field during a session offers "Record as an in-world change?" — one key accepts, Esc keeps it a correction.
- **Caused by:** when recording a change, events open at that date are suggested as its cause ("Caused by: Siege of Highmoor"), which anchors the change to that event.
- **Fuzzy dates:** precision year/month/day plus "circa"; either side of a range may stay open; any bound can be an event anchor picked from a list. The Timeline view (§E) supports dragging facts to new dates.
- **Advancing time:** ending a session asks how much in-world time passed (a few hours, 1 day, 1 week, custom) and moves the campaign date, so later quick captures land on the right date.

### Players and the future

Players view the world at the campaign date or earlier; later dates are spoilers and are hidden by default. A GM can allow players to view later dates per world. Combined with §A, a player sees only facts they have been shown, as they were at the chosen date.

**This is a display rule, not a secret** (decided in plan 5b): sync sends whole documents, so a field's future-dated values do reach players' devices; the app never shows them, but a player inspecting their files could. Anything that would truly spoil the game belongs in a GM secret (§A), which never reaches players' machines.

### Markdown mirror

Timelines are written in frontmatter as lists, e.g. `Ruler: [{ value: "[[House Varn]]", to: "300-01-01" }, { value: "[[House Hale]]", from: "@The Flood of 340" }]`; dated body blocks as `:::when from="340" … :::`. Dates use the world's default calendar; `@Name` means an event anchor.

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

The server checks every doc request against role and doc name and refuses anything not listed for that role. Every server doc name starts with the world id (plan 5b), so each doc belongs to exactly one world. Viewers receive only the index, public entity docs and the journal, all read-only.

| Doc | Contains | Received by |
|---|---|---|
| `<world>/index` | Public types and entities | All members |
| `<world>/gm-index` | Secret entities and types | Owner, GM |
| `<world>/entity/<id>` | Public fields and body | All members; players write only entities they own |
| `<world>/entity/<id>/gm` | GM-only fields (FieldDef flag `gmOnly`) and secret body blocks | Owner, GM |
| `<world>/known/<userId>` | Content revealed to that player only | That player, owner, GM |
| `<world>/journal` | Party journal | All members; players, GMs and owner write |
| `<world>/notes/<userId>` | Private notes | That user; owner/GM only if the user enables "GM can read my notes" (default off) |
| `<world>/map/<id>/gm` | Secret map features and fog (§C) | Owner, GM |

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

## §E Timelines, family trees, graph (phase 3)

Calendars, dated facts and the viewing date are defined in §T (phase 1). Every view below shows the world at the current viewing date.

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
