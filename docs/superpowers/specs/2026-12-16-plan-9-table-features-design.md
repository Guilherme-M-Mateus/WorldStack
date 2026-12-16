# Plan 9 — Table features: secrets, sessions, journal, characters, notes

Approved direction, 2026-12-16. Implements [Features §A and §B](2026-12-14-worldstack-features-design.md#a-roles-secrets--reveals-phase-1) with the simplifications below. Where this spec and §A/§B differ, this spec wins.

## What already exists

- Server (`apps/server/src/docs.ts`, `sync.ts`): doc kinds `index`, `gm-index`, `entity`, `entity-gm`, `known`, `journal`, `notes` with per-role access; players and viewers read only entities listed in the public index; `notes_shared` per member with `GET`/`PATCH` on the members API.
- Sync client (`packages/sync-client/src/sync.ts`): replicates those docs per role into local storage; `canWrite` lets players write entities whose index entry lists them in `owners`, plus the journal and their own notes.
- Core: `FieldDef.gmOnly` (parsed, validated, written under `gm:` in the mirror). `IndexEntry.owners: string[]` (always empty today).
- UI: GM-only fields are **hidden**, not stored anywhere. No secret entities, journal, notes, sessions or player view.

## Scope and order

One plan, three phases, each its own stacked PR:

| Phase | Delivers | Depends on |
|---|---|---|
| **9a Secrets and reveals** | GM docs, GM section, secret entities, reveals to everyone or chosen players, View as, `:::secret` mirror | 8d |
| **9b Sessions, run mode, journal** | Session type, run mode, Quick NPC, end session, party journal, Sessions links group | 9a |
| **9c Player characters and notes** | Played by, pinned characters, private notes, "GM can read my notes" | 9a |

Out of scope: secret **types** (types stay public, so a type name can still hint at a secret), inline secret blocks interleaved with public text, per-map secret layers and fog (§C), name suggestions for Quick NPC (§F), moving AI proposals or battle maps into GM docs.

## 9a — Secrets and reveals

### GM doc

`entity/<id>/gm`, received only by owner and GM. Roots:

- `fields`: Y.Map of GM-only field values, same value shapes as the public `fields` root.
- `body`: Y.XmlFragment, the **GM section**.
- `reveals`: Y.Map of reveal records (below).

The page shows GM-only fields in the infobox (marked GM only) and the GM section under the public body with a distinct "GM only" style. Players and viewers never receive the GM doc; their UI shows neither.

### Secret entities

- A secret entity's index entry lives in `gm-index` (`entities` root, same `IndexEntry` shape) instead of `index`. Its public doc `entity/<id>` exists as usual; the server already refuses it to players and viewers because the id is not in the public index.
- **New entities are secret by default** (GM and owner creating). Existing entities stay public. AI Keep NPC and Quick NPC follow the same rule; Keep's "players will see this" confirmation is removed.
- **Reveal** (whole entity, to everyone) moves the entry from `gm-index` to `index` in one transaction. **Make secret again** moves it back, with a warning that players who already received it keep their copy.
- Links and search for GMs cover both indexes. Entity lookups (name resolution, backlinks, the AI's world access) read the union for GMs and only the public index plus `known` entries for players.

### Reveals

- **To everyone, text:** select text in the GM section → **Reveal to everyone** moves it (cut from GM section, appended to the public body).
- **To everyone, field:** a GM-only field's value is copied into the public doc's `fields` and removed from the GM doc. The infobox shows a GM-only field whenever the public doc has a value for it.
- **To chosen players:** writes a snapshot into each selected player's `known/<userId>` doc:
  - text selection or whole GM section → a snippet (rich text copy), shown in a **Known to you** box on that entity's page;
  - a field → a snippet holding the field id and value, shown in the infobox styled "Known to you";
  - a secret entity → its index entry into `known`'s `entities` root plus a snapshot of its public fields and body; the player's navigator, links and page view treat it as a normal entity marked "Known to you".
- Known doc roots: `entities` (Y.Map of IndexEntry), `snippets` (Y.Map snippetId → `{ entityId, kind: 'text'|'field'|'entity', fieldId?, value?, body?: Y.XmlFragment, at }`).
- The GM doc's `reveals` map records each player reveal: `{ snippetId, userId, kind, fieldId?, sourceHash, at }`. For field and entity reveals, when the hash of the current source differs, the GM sees **Update reveal**, which rewrites the snippet. Text-selection reveals are not tracked for updates (shortcut, documented in code).
- A **Revealed to** list on the GM page shows each reveal with **Remove**, which deletes the snippet with a warning that the player may already have seen or copied it.
- Revealing to players needs world members, so it is available only in synced worlds; local worlds have reveal-to-everyone only.

### View as

A switcher in the workspace (GM and owner only): **GM**, each player by name, **Viewer**. It runs the same pure filter functions in `packages/core` that players' clients use to decide what is visible (index entries, fields, GM section, known snippets). Read-only while previewing.

### Mirror

- GM folder: GM section written after the public body as a `:::secret` fenced block; GM-only field values under `gm:` (exists). Importing reads `:::secret` back into the GM section.
- Player folder: only what that player has (public content plus known snippets in a `:::known` block, written only, not imported).

### AI

Assistant tools for the GM read GM fields, the GM section and secret entities. Change sets can create secret entities (the default) and edit the GM section. Proposals stay in local storage as today.

## 9b — Sessions, run mode, journal

### Session type

Built-in template **Session**, added to a world the first time a GM opens Sessions (no migration for worlds that never use it). Fields: Number (number), Real date (text, ISO date), In-world date (calendar date, §T), Attendees (links to entities, intended for player characters). The public body is the **Recap**; the GM section is the **Prep**, so prep is secret automatically. New sessions are public entities (overrides secret-by-default) with the next number pre-filled.

### Run mode

Opened from a session page with **Run**. Layout: Prep on the left; on the right, every entity mentioned in Prep (via existing link extraction), clicking one opens it in Spread mode. **Quick NPC** (one keystroke, e.g. `Ctrl+Shift+N`): name + type, creates a secret entity and inserts a mention into the scratch. **Scratch**: a rich-text area stored in the session's GM doc (`scratch` root). **End session**: appends scratch to the Recap draft, clears scratch, appends a heading "Session N · <real date>" to the journal, and offers to advance the campaign date (existing calendar code).

### Party journal

The `journal` doc (root `body`, Y.XmlFragment): a Journal page in the navigator. Owner, GM and players edit; viewers read. Local worlds have a journal too.

### Links panel

Entities mentioned by sessions get a **Sessions** group in their Links panel (backlinks whose source type is Session).

## 9c — Player characters and notes

- **Played by** (GM and owner only) in the infobox: pick world members with role player; stored as `owners` on the index entry. The existing `canWrite` then lets those players edit that entity's public doc. Players never receive its GM doc.
- A player's own characters are pinned at the top of their navigator.
- **Private notes:** `notes/<userId>` (root `body`, Y.XmlFragment, entity mentions allowed), a Notes page in the navigator for owner, GM and players. Setting **GM can read my notes** (default off) uses the existing members API. GMs see shared players' notes read-only under that player's name.

## Testing

- Core unit tests: filters (what a GM, a player with and without known snippets, and a viewer sees), reveal operations (move, copy, update hash, remove), secret-by-default create, Session template, mirror `:::secret` round-trip.
- Storage tests: GM docs, known and journal docs persist and reload.
- Server probe: a player cannot open any `/gm` doc, `gm-index`, another player's `known` or `notes`, or a secret entity's public doc; a player can write an entity only when in `owners`.
- Desktop end to end: GM creates a secret entity, reveals a field to one player, previews as that player and as a viewer; runs a session and ends it into the journal.
