# WorldStack Foundation — Design Spec

Date: 2026-12-14
Status: Approved. Revised 2026-12-14 by the [features spec](2026-12-14-worldstack-features-design.md): roles, secret docs, and new field kinds (marked below).

WorldStack is an open-source worldbuilding suite. This spec covers the **foundation**: platform, data model, storage, sync, server, file access, AI assistant plumbing, and UI base. Feature modules (maps, timelines, family trees, relationship graphs, etc.) and the visual design each get their own spec later and build on the `core` contract defined here.

## Goals

- Desktop app that works fully offline.
- Each world is independently **local** or **synced** to a self-hosted server; both kinds coexist in one app, and a user can be connected to several servers.
- Synced worlds support **real-time multi-user editing** with conflict-free merges, including edits made offline.
- Users define their own entity types and fields (templates ship by default).
- World content is readable and editable outside the app as plain Markdown files.
- An AI assistant can read the world and propose edits; a human approves every change.
- Server setup is `docker compose up` plus a domain name.

## Non-goals (for this spec)

- Feature modules (maps, timelines, family trees, graphs) — separate specs.
- (Revised: fictional calendars and dated facts are now phase 1 — features spec §T. Field values may be a timeline, entity meta gains an `exists` range, and link/relationship entries and body blocks gain optional ranges.)
- Version history browsing UI (Yjs keeps history; a browser for it is a later feature).
- Arbitrary per-field ACLs. (Revised: secrets use separate GM docs and per-player reveal docs, and players can write entities they own — features spec §A.)
- Mobile apps. Code signing for desktop releases (decide near first release).

## Stack

| Concern | Choice |
|---|---|
| Language | TypeScript everywhere |
| Desktop shell | Tauri |
| UI | React, Radix primitives, Tailwind, own components (shadcn-style) |
| CRDT | Yjs |
| Rich text | TipTap / ProseMirror bound to `Y.XmlFragment` |
| Sync server | Hocuspocus |
| Local storage | SQLite (WAL mode) |
| Server storage | SQLite by default, Postgres optional |
| Monorepo | pnpm workspaces |
| Tests | Vitest, Playwright |
| CI | GitHub Actions |

## 1. Package layout

| Package | Responsibility | Depends on |
|---|---|---|
| `packages/core` | World data model on top of Yjs: types, entities, fields, links, field validation, type-change rules. Pure: no UI, no I/O. | `yjs` |
| `packages/storage` | Persist/load Yjs docs and assets for one world folder; maintain the local search + backlink index; run the Markdown mirror; snapshots. | `core`, SQLite |
| `packages/sync-client` | Attach a world to a server via Hocuspocus provider; online/offline state; put-online and make-local-copy flows. | `core`, `storage` |
| `packages/ai` | AI tools (search, read, propose), proposal queue logic, provider adapters, MCP server. | `core`, `storage` |
| `packages/ui` | React app: world list, entity editor, type editor, search, proposal review, AI chat. Talks to other packages only through their public interfaces. | all above |
| `apps/desktop` | Tauri shell: filesystem, windowing, menus, keychain, auto-update. Thin wrapper around `ui`. | `ui` |
| `apps/server` | Hocuspocus + HTTP API (accounts, invites, world list, assets). One Docker image. | `core` |

Rules:
- Feature modules read and write world data only through `core`.
- A world is opened the same way whether local or synced; `sync-client` is attached or not.
- The server uses `core` to validate incoming edits.

## 2. Data model

**IDs:** every world, type, field, and entity has an immutable UUIDv7. Names are labels only.

**World index doc** — one per world, always loaded:

```
meta:      Y.Map   { id, name, description, created, schemaVersion }
types:     Y.Map   typeId → { name, icon, color, fields: Y.Array<FieldDef> }
entities:  Y.Map   entityId → { typeId, name, updated }
proposals: Y.Map   proposalId → Proposal      (see §6)
```

`FieldDef = { id, label, kind, options }`. Kinds: `text`, `number`, `date` (plain text for now), `boolean`, `select`, `link` (one or many entities, optional allowed types), `image`, `list`. Revised: `FieldDef` gains a `gmOnly` flag; phase 3 adds real `date`, relation links with automatic inverses, and `relationship` (features spec §A, §E).

Default templates: Character, Location, Faction, Item, Event, Note, Chapter. Built-in types added by features: Session (phase 1), Map (phase 2), Language (phase 4).

Revised: index entries gain `owners: [userId]` (player characters), and secret entities/types live in a separate `<world>/gm-index` doc (features spec §A).

**Entity doc** — one per entity, loaded on demand:

```
fields: Y.Map          fieldId → value
body:   Y.XmlFragment  rich text, may contain entity mentions
```

`name` and `typeId` live in both the entity doc and its index entry; `core` keeps them in sync so lists never open entity docs.

**Links & backlinks:** links come from `link` fields and body mentions. Backlinks are never stored; the local SQLite index derives them when an entity doc changes.

**Type changes:**
- Rename field: label changes only; values are keyed by field id.
- Delete field: definition removed; values stay in entity docs as orphans, shown under "removed fields" on the entity for manual cleanup.
- Change field kind: `core` converts values it can; values it cannot convert are kept and flagged "needs attention", never overwritten.
- Delete type: blocked while entities use it.

**Assets:** content-addressed, `assets/<sha256>.<ext>`; fields reference the hash. Sync only transfers hashes the other side lacks.

## 3. Storage & the Markdown mirror

A world is a folder:

```
My World/
  Character/Aria Varn.md
  Location/Port Sel.md
  _types/Character.yaml
  .worldstack/
    world.sqlite      Yjs updates + search/backlink index
    assets/
    snapshots/
    mirror-state      last-written hash per file
```

**Entity file format:** YAML frontmatter holds `id`, `type`, and field values keyed by field label; the body is Markdown. Links are written `[[Entity Name]]`. Resolution goes through the frontmatter `id`, so renaming a file does not break links; the app rewrites `[[...]]` text on rename. If two entities share a name, links are written `[[Name|id]]`.

**App → files:** on doc change, the entity's `.md` is rewritten after ~1 s debounce.

**Files → app:** a file watcher detects external edits. The file is diffed against the version the app last wrote (from `mirror-state`), and only the changed parts are applied as Yjs operations, so concurrent edits from collaborators merge rather than get overwritten.
- New `.md` in a type folder → new entity (id written back into its frontmatter).
- Deleted `.md` → entity moved to in-app trash, not hard-deleted.
- Edited `_types/*.yaml` → type change, subject to the type-change rules in §2.
- Unparseable file (bad YAML) → ignored, warning shown in app; the app does not overwrite it until it parses again.

**Editor constraint:** the rich-text editor only offers formatting Markdown can represent: headings, bold/italic, lists, tables, images, links, mentions, block quotes/callouts.

The mirror runs for both local and synced worlds (synced worlds mirror their local cache).

## 4. Sync & server

**Connection:** one WebSocket per server per desktop window, multiplexing all docs in that window (see the Plan 5c.1 session design). Doc names: `<worldId>/index`, `<worldId>/entity/<entityId>`, and the per-role docs of features spec §A, all prefixed with the world id. Assets over HTTP: `PUT/GET /api/worlds/:id/assets/:hash`.

**Auth:**
1. HTTP login returns a short-lived access token and a refresh token; desktop stores them in the OS keychain.
2. Hocuspocus `onAuthenticate` verifies the token and the user's role in the world.
3. Roles are **owner, GM, player, viewer** (revised; see features spec §A for the doc-by-doc access table). Viewers are read-only and the server drops their updates; players write only entities they own, the party journal, and their notes; GMs and owners write everything. Only the owner manages members and deletes the world.
4. Role changes take effect immediately: the server closes the user's connections; they reconnect with the new role. Data already on a removed user's machine stays there; the UI says so when removing someone.

**Offline & merge:** every edit is written to local `world.sqlite` first, then sent if online. On reconnect Yjs exchanges state vectors and transfers only missing updates.

**Local cache:** a synced world is fully replicated to disk in the background so it opens offline. Only open docs are held in memory.

**Moving worlds:**
- *Put online:* choose a signed-in server → server creates the world with the user as owner → app uploads all docs and missing assets → folder marked synced.
- *Make local copy:* download everything into a new world with a new id; the online world is untouched.

**Server:**
- Single Docker image. Env config: `PUBLIC_URL`, `DATA_DIR`, optional `DATABASE_URL` (Postgres).
- First registered account is admin. Sign-up is then closed by default: others register with a valid invite link, or once the admin opens sign-up (revised in plan 5a).
- Passwords hashed with argon2.
- Invites are links carrying a role, an expiry, and single- or multi-use.
- Docs persisted ~2 s after the last edit.
- Repo ships `docker-compose.yml` with Caddy for automatic HTTPS, plus a backup volume.
- OIDC login can be added later without changing the account/role model.

## 5. Data safety, errors, testing

**Data safety:**
- Writes go to local SQLite (WAL) first; a crash loses at most the in-flight keystroke.
- Automatic snapshots on launch and daily; pruned to 7 daily + 4 weekly. Restore creates a new world, never overwrites.
- Server takes its own scheduled snapshots.
- `schemaVersion` check: a world from a newer WorldStack opens read-only in an older app with an "update to edit" notice.

**Errors the user sees:**

| Situation | Behavior |
|---|---|
| Offline / server unreachable | World stays editable; status pill "offline · N changes pending"; retry with backoff |
| Access token expired | Silent refresh; prompt sign-in only if refresh fails; edits keep saving locally |
| Access revoked | World turns read-only locally; banner offers "make local copy" |
| Asset missing | Placeholder with retry; rest of entity loads |
| Corrupt entity doc | Only that entity fails to open; offer restore from server or snapshot |
| Bad external Markdown/YAML | Ignored with warning; file not overwritten until it parses |
| UI panel crash | Error boundary replaces just that panel |

**Testing:**
- `core` (Vitest, most tests): field validation, type-change rules, concurrent edits on two Yjs docs converge.
- `storage`: real temp SQLite files — persist/reopen, index rebuild, backlinks, Markdown mirror round-trip, external edit merged while a concurrent Yjs edit happens.
- Sync integration: in-process server + two clients — offline edits merge on reconnect, viewer writes dropped, player refused GM docs, revoked user disconnected.
- `ai`: proposals apply correctly; stale proposals (target changed since) are detected.
- E2E (Playwright, web build of `ui`): create world → add type → add entity → link two entities.
- CI on every PR; desktop builds for Windows/macOS/Linux on tagged releases.

## 6. AI assistant

**Rule:** the AI never changes a world directly. It reads, and it **proposes**; a human accepts or rejects each proposal.

**Tools** (shared by every AI path): `search`, `read_entity`, `list_types`, `list_entities`, `propose_edit`, `propose_entity`, `propose_type`.

**Proposal queue:** stored in the world index doc (`proposals` map), so all collaborators in a synced world see pending proposals; any GM or owner can accept or reject. The AI reads only what its user can read: a player's assistant never sees GM docs or other players' reveals. Proposals touching secret content are stored in the GM index, not the public one. A proposal records its target, the change, the base state it was made against, and its author (which AI path, on whose behalf). Accepting a proposal whose target changed since its base shows the diff against current state before applying.

**Path 1 — in-app chat:** bring your own provider. Adapters for Anthropic, OpenAI, OpenAI-compatible endpoints, and local models via Ollama / LM Studio. Keys in the OS keychain. AI is off until configured.

**Path 2 — MCP server:** the desktop app exposes the same tools as a local MCP server (localhost only), so users can use their existing Claude, ChatGPT, or other subscription through the vendor's own app. Enabled per world, off by default. This is the supported way to use subscriptions; WorldStack does not log into consumer subscriptions directly.

## 7. UI base

- Radix primitives + Tailwind; components owned in `packages/ui` (shadcn-style), not a third-party styled library.
- All colors, fonts, radii, and spacing are CSS-variable tokens. Light and dark themes ship first; the token layer allows per-world themes later.
- Visual identity (style, layout, logo) is decided in the design phase.

## Open items for later specs

- Visual design and layout of the app.
- Feature modules: maps, timelines (with fictional calendars), family trees, relationship graph.
- Version history browser.
- Web client served by the server.
- Code signing for releases.
