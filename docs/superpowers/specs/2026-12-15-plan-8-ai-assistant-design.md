# Plan 8 — AI assistant

Approved direction, 2026-12-15. This refines [foundation §6](2026-12-14-worldstack-foundation-design.md#6-ai-assistant). The AI has two jobs: help the GM build the world, and help the GM at the table in real time. It still never changes a world directly; every write is a proposal or an explicit **Keep**.

## Scope and order

| Plan | Delivers | Depends on |
|---|---|---|
| **8a AI core** | Providers, desktop streaming bridge, agent loop, world tools, proposal queue, chat tab, MCP server | Plans 1–7 |
| **8b Rules knowledge base** | Local Open5e index, per-book toggles, rules tools, cited RAW answers | 8a |
| **10 Battle maps (VTT-lite)** | Own spec. Battle-map images with a square or hex grid, draggable tokens linked to an entity or stat block, GM screen only, no live sync | Plan 6.5a map viewer |
| **8c Table assistant** | Quick-ask bar, encounter and NPC cards, fairness checks, variety system | 8a, 8b, 10 |

Build order: 8a → 8b → 10 → 8c. Plan 9 (secrets, sessions, journal) is unchanged; 8c reads session prep once Plan 9 exists but does not need it.

Plan 10 reverses the features-spec rule "not a virtual tabletop". It stays limited: no initiative tracker, dice, fog of war, player view or synced token movement.

## 8a — AI core

### Providers

`packages/ai` defines one interface: `chat(messages, tools, options) → AsyncIterable<TextDelta | ToolCall | Done>`. Two adapters:

- **Anthropic Messages.**
- **OpenAI Chat Completions**, which also covers OpenAI-compatible endpoints, Ollama and LM Studio.

Settings store the provider, endpoint and a model per task class: `creative` (generators, worldbuilding) and `precise` (rules, lookups). AI is off until configured.

### Desktop bridge

A new Tauri command `ai_stream` sends provider requests. It:

- only accepts the endpoint saved in Settings (https, or http on localhost for local models);
- streams the response body to the webview as events, with no fixed timeout and an abort handle;
- reads the API key from the OS keychain in Rust and adds the auth header itself. The key never enters the webview.

The existing `http` command stays limited to the sync server's `/api/` routes.

### Agent loop

Plain tool-calling loop, no framework. Limit of 12 tool steps per request, abortable. A tool error is returned to the model as the tool result; a provider error ends the request.

### World tools

All tools run with the user's read permissions: a player's assistant never sees GM docs or other players' reveals.

- Read: `search`, `read_entity`, `list_types`, `list_entities`, `timeline(entityId | {from, to})`. `timeline` returns dated facts (Plan 4), so questions about past events are answered from records, not inferred.
- Propose: `propose_edit`, `propose_entity`, `propose_type`, stored in the index doc's `proposals` map as foundation §6 describes.

### Context

Each request starts with a short world summary: types, campaign date, party (8c), and the open entity. Everything else is fetched through tools, so world size does not limit context.

### UI

The companion panel's AI tab streams replies and shows each tool call as a line ("Read: Baron Velk"). Entity names in replies are links. Proposals appear in the Proposals tab.

### MCP server

Localhost only, enabled per world, off by default. Exposes the world tools and, after 8b, the rules tools.

### Errors

Missing or invalid key, provider unavailable, or step limit reached: one line in the chat with **Retry**. Nothing is written without a proposal or Keep.

## 8b — Rules knowledge base

### Storage

`rules.sqlite` in the app data directory, shared by all worlds and never synced:

- `entries(id, document, kind, name, cr, type, size, environments, rarity, json)`, where `kind` is `creature`, `spell`, `item`, `magicitem`, `condition`, `rule`, `feat`, `class` or `species`;
- an FTS5 table over name and body, using the tokenizer from `packages/storage/src/migrate.ts`.

### Download

**Settings → Rules → Download** fetches Open5e data once per document through a desktop command allowed to that host only. The plan decides between the Open5e v2 API and the bulk JSON in the open5e-api repository, preferring the one with complete, stable data. **Update** refetches. Nothing needs network access after download.

### Settings

- Master switch **Use D&D knowledge base**. Off: the model gets no rules tools and its prompt says no rules source is available.
- One toggle per document, showing its license (OGL 1.0a or CC-BY-4.0) and the attribution text the license requires.

### Tools

- `search_rules(query, kinds?)`: top matches as snippets with IDs.
- `get_rule(id)`, `get_statblock(id)`: full text.
- `find_monsters({cr_min, cr_max, type, environment, size, exclude_ids})`.
- `find_items({rarity, type, exclude_ids})`.

Disabled documents are excluded from every tool.

### RAW answers

The `precise` prompt requires every rules claim to come from a tool result and carry a citation ("SRD 5.1 · Grappling"). When nothing relevant is found, the answer says the open rules do not cover it and that it may be in the PHB or DMG, then may offer a ruling labelled **Not RAW**. Citations render as chips that open the source text in a side panel.

Out of scope: homebrew monsters and rules as world entities. They can join `find_monsters` later.

## 8c — Table assistant

### Entry points

A quick-ask bar (`Ctrl+Space`) available everywhere, plus the AI tab. The model picks the task from the request; there is no mode switch.

### Cards

Generators return structured output, validated against a schema and rendered as cards:

- **Encounter:** title, one-line hook, monsters (`statblockId`, count, role, tactics), terrain features, one twist, computed difficulty, battle map (chosen with `list_battlemaps(tags)` from Plan 10) with tokens pre-placed.
- **NPC:** name, role, look, voice or mannerism, want, secret, a way to stall the party, links to related entities.

Every card has **Keep**, **Reroll** and a nudge field. Keep is the GM's approval: it creates the entities directly (an NPC; an Encounter linking its stat blocks and battle map). Kept NPCs are secret by default. Invalid model output is retried once, then shown as an error line.

### Fairness

- **Encounters:** `rateEncounter(party, monsters)` in `packages/ai` is pure, tested code returning XP budget and difficulty. The plan confirms which encounter-budget table the enabled SRD documents contain and uses it. The model adds what the numbers miss: action economy, save-or-suck effects, gaps in the party's options.
- **Items:** the model compares the item with 3–5 items of the same rarity from `find_items`. The card labels this as judgment.

### Variety

1. **Code-chosen seeds.** Before each generation, code samples 3–5 world facts (nearby locations, active factions, recent dated events, open plot threads) and 1–2 entries from inspiration tables (motive, complication, twist). The prompt requires the model to use them.
2. **History.** A per-world log of generated cards (names, monster IDs, twists), stored locally and not synced. The latest 30 go into the prompt as exclusions; recent monster IDs go into `exclude_ids`.
3. **Name blocklist.** A short list of names models overuse. Names from world cultures replace it once §F exists.
4. **Temperature per task class.** Higher for `creative`, low for `precise`.
5. **Reroll** draws new seeds and adds the previous card to the exclusions.

### Party

A world setting lists the player-character entities. Code reads levels from Character fields, with a manual override per character.

### Context

The 8a world summary, the open entity, and the current session's prep once Plan 9 exists.

## Testing

- A scripted fake provider replays fixed tool calls. Agent-loop tests: step limit, abort, tool errors returned to the model, permission filtering.
- Adapter tests use recorded streaming responses for both protocols, including tool calls split across chunks.
- Rules tests use a small Open5e fixture: `find_monsters` filters, safe FTS queries, disabled documents excluded, citation format.
- `rateEncounter` against worked examples from the chosen SRD table; seed sampling with a fixed random seed; history trimming.
- Desktop end to end: configure the fake provider, generate an NPC, Keep it, confirm a secret entity exists.
- A manual eval script (not in CI) generates 20 NPCs and 20 encounters for a sample world and reports name and monster repetition. Run it after prompt changes.

## Changes made while planning (2026-12-15)

The implementation plans ([8a](../plans/2026-12-15-plan-8a-ai-core.md), [8b](../plans/2026-12-15-plan-8b-rules-knowledge-base.md), [8c](../plans/2026-12-15-plan-8c-table-assistant.md)) refine this design:

- **Build order** is now 8a → 8b → 10 → 8c; Plan 10 (battle maps) stores maps on this computer only.
- **Proposals are stored locally**, not in the index doc: the index is readable by players, so AI drafts there would leak. They can move to the GM index once Plan 9 adds GM documents to local storage.
- **Proposals use the Markdown mirror format** and its three-way merge, so a stale proposal merges with edits made since.
- **No `temperature` on Anthropic requests** (API version `2026-10-21` rejects it). Task classes map to `effort`; variety comes from code-drawn seeds. Default model `claude-opus-5-5`.
- **Quick-ask** is the assistant panel opened with Ctrl+Space, with **Ask** and **Create** buttons.
- **Kept NPCs are public in synced worlds** until Plan 9 adds secrets (Keep asks first). Encounters are kept as battle-map copies, not entities.
- **Not yet planned:** the manual repetition eval (20 NPCs and 20 encounters, reporting repeated names and monsters). Write it after 8c, once real output exists to measure.
