# Plan 8d — Assistant tools: change sets, maps, vision, formatting

Approved direction, 2026-12-16. Extends [Plan 8](2026-12-15-plan-8-ai-assistant-design.md) (8a–8c, merged). Four additions: better entity management, pin placement on maps, image viewing, and Markdown in the chat. The Plan 8 rule stands: **the AI never changes a world directly.** Every new kind of change is a proposal the GM accepts.

## Scope and order

One plan, four phases, each its own stacked PR:

| Phase | Delivers | Depends on |
|---|---|---|
| **1 Formatting** | Markdown rendering of chat messages | 8a–8c |
| **2 Change sets** | Proposal = list of operations; entity management tools; new Proposals tab | 1 |
| **3 Maps and pins** | Map read tools, pin proposals, map preview with dragging | 2 |
| **4 Vision** | Image message parts, view tools, pasted images, text-only fallback | 3 |

Out of scope: permanent deletion (emptying the trash, `purgeEntity`), deleting types, changing an entity's type, editing battle-map tokens through proposals, rich-text input, opening web links in the system browser.

## Phase 1 — Formatting

- Chat messages (assistant and user) render as Markdown with `react-markdown` and `remark-gfm`: headings, emphasis, lists and task lists, tables, code blocks, quotes, rules.
- Raw HTML is shown as escaped text, never rendered (`react-markdown`'s default; no `rehype-raw`, no `skipHtml`). Answers quote world text and Open5e content, so this is a trust boundary.
- A pure function rewrites `[[Name]]` to `[Name](entity:Name)` before parsing, outside code spans and fenced blocks. The `a` component renders `entity:` links as entity buttons (as today), `rule:<id>` links as citation chips (as today), and `http(s):` links as styled text with the address and a **Copy link** button. Any other scheme renders as plain text. Following a link inside the webview would navigate away from the app.
- Rendering re-runs as text streams. Incomplete constructs (an unclosed fence or table) show as plain text until they close.
- Wide tables and code scroll horizontally inside the panel. Styles use the theme variables.
- The input stays a plain `textarea`.

## Phase 2 — Change sets and entity management

### Proposal shape

```ts
type ChangeSet = { id: string; created: number; author: string; note: string; ops: Op[] };
```

Stored in the 8a `local` table (kind `proposal`). On read, an 8a proposal (`kind: 'edit' | 'entity' | 'type'`) becomes a change set with one operation. Change sets that fail validation are skipped, as invalid proposals are today.

Operations (each has an `id` unique within its set):

| Op | Fields | Apply |
|---|---|---|
| `edit` | `entityId, base, proposed` | 8a three-way merge (`applyEntityFile`) |
| `entity` | `ref, typeId, proposed` | `createEntity` + `applyEntityFile`; `ref` names it for later ops |
| `type` | `def` | `addType` |
| `fields` | `entityId, set: { [label]: value \| null }` | `setField` per label (dated values and `exists` in mirror syntax); `null` clears |
| `page` | `entityId, mode: 'append' \| 'replace', markdown` | `markdownToBody` into the entity body |
| `rename` | `entityId, name` | `renameEntity` |
| `trash` | `entityId` | `trashEntity` |
| `restore` | `entityId` | `restoreEntity` |
| `type_change` | `typeId, add?: NewFieldDef[], remove?: fieldId[], choices?: { fieldId, choices }[]` | `addField`, `removeField`, `setFieldOptions` |
| `pins` | phase 3 | |
| `image` | phase 4 | |

Wherever an operation takes `entityId`, it also accepts `ref:<ref>` naming an `entity` op earlier in the same set.

### Grouping

- In the chat, every proposal made during one `runAgent` call goes into one change set. The first propose call creates it, later calls append operations, and the set is saved after each call so an aborted answer keeps what it proposed.
- Over MCP, each call is its own set. Every propose tool takes a list, so clients batch within a call.

### Preview and apply

- Preview per operation:
  - `edit`, `entity`, `fields` and `page`: a text diff of the Markdown file.
  - `rename`, `trash` and `restore`: one line.
  - `type_change`: the field list before and after.
- Staleness per operation: the `edit` base differs, the entity is gone or already in the trash, the field or type no longer exists, or the restore target is not in the trash.
- Accept applies the ticked operations in order. Each reports `applied`, `skipped` (with the failed operation it depends on) or `failed` (with the reason). A failure does not roll back earlier operations. Operations whose `ref` points at a failed or unticked `entity` op are skipped.
- Permissions are checked at accept time: `ctx.can(entityId)` for entity operations, manager rights for `type`, `type_change` and `restore`.
- The set is removed once every operation is applied, skipped or rejected. A partly accepted set keeps its unticked operations.

### Tools

New read tools:
- `list_trash`: id, name, type, trashed date.
- `backlinks(entityId)`: visible entities whose page text or link fields reference it (`extractLinks`), at most 100.

New propose tools, each taking a list of items and a `note`:
- `propose_fields`
- `propose_page`
- `propose_rename`
- `propose_trash`
- `propose_restore`
- `propose_type_change`

`propose_edit`, `propose_entity` and `propose_type` keep their inputs. `propose_entity` returns the `ref` of each new entity.

All propose tools validate fully before adding anything to the set (labels exist, values parse, entities visible, names valid) and return the problems as a tool error, so the model can correct itself. As in 8a, only users who can edit the world get them.

### Proposals tab

- One card per change set: author, note, and a summary line ("3 new entities, 5 pins, 1 rename").
- One row per operation, each with a checkbox and its preview.
- **Accept selected**, **Accept all** and **Reject** buttons.
- After accepting, a result line per operation.
- The tab badge counts pending sets.

## Phase 3 — Maps and pins

A map is an entity of `MAP_TYPE` with a base image (`MapBase`, an asset hash) and pins in its public doc's `map` root: `pin:<uuid> → { type: 'Point', coordinates: [x, y], entityId }`, with x and y as fractions of the image from the top left.

Tools:
- `list_maps`: id, name, pin count, whether it has a base image.
- `read_map(mapId)`: the image's width and height in pixels, and each pin as `{ pin, entityId, name, x, y }` (3 decimals). Pins for entities hidden at the viewing date are left out.
- `propose_pins(mapId, add?: [{ entity, x, y }], move?: [{ pin, x, y }], remove?: [pin])`:
  - `entity` is an id or `ref:<ref>`.
  - Validation: the map is a visible `MAP_TYPE` entity; coordinates are finite and within 0–1; each entity is pinned at most once per map, counting existing pins and the set's other pin operations; `move` and `remove` name existing pins.
  - Applying sets or deletes `pin:<uuid>` keys in the map doc's `map` root.

Pin preview, a component shared with the map view:
- The map image with existing pins dimmed and proposed pins highlighted: added in green, moved with an arrow from the old position, removed crossed out.
- Proposed pins can be dragged before accepting. A drop writes the new coordinates into the stored change set with `putLocal`.
- In a synced world the card says that pins are visible to players.

## Phase 4 — Vision

### Message parts

```ts
| { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string /* base64 */ }
```

Allowed in user messages (pasted images) and as an `images` list on `tool_result` parts.

- Anthropic: `image` blocks with a base64 `source`, placed inside the `tool_result` content and in user content.
- OpenAI-compatible: the `tool` message carries the text. Its images follow in one extra `user` message of `image_url` parts with data URLs, because Chat Completions does not accept images in tool messages. Pasted images become `image_url` parts of the user message.

History stays append-only. Images stay in it for the rest of the conversation.

### Rendering port

`packages/ai` defines `ImagePort.render(source, options) → { mediaType, data, width, height }`. `packages/ui` implements it with an `OffscreenCanvas`:

- `map`: the base image, pin markers with entity names (pins hidden at the viewing date drawn without names), and a labelled coordinate grid with lines every 0.1 and ticks every 0.05. An optional `region { x0, y0, x1, y1 }` crops before scaling, and the grid labels keep full-map coordinates.
- `entity-image`: the value of an image field (by label; galleries by index).
- `battlemap`: the image, its square or hex grid, and the tokens with their labels.
- Every output is scaled so its long edge is at most 1568 px, encoded as JPEG (quality 0.85; PNG for images with transparency), and refused above 5 MB after one further halving.

### Tools

- `view_map(mapId, region?)`
- `view_image(entityId, field?, index?)`
- `view_battlemap(id)`: only where battle maps are available (GM, desktop)

Each returns a short text description (map name, size, what is drawn) with the image attached.

Pasted images:
- Paste, drop or the paperclip button add images to the next message: PNG, JPEG, WebP or GIF (first frame), up to 4 per message and 16 MiB each before scaling.
- Thumbnails show above the input and can be removed before sending.
- `propose_image(entityId, field, attachment, index?)` adds an `image` operation. It stores the original pasted bytes with `putAsset` when applied and sets the field to the new hash; gallery fields append.

### Errors

| Problem | Handling |
|---|---|
| The provider rejects image input (HTTP 400 mentioning images or vision, or the model setting is off) | Retry the request once with each image of the latest message replaced by the text "[image omitted: this model cannot read images]". Set "Can see images" off for that provider and model, and tell the user in a chat note. The setting can be switched back on in Assistant settings. |
| Asset missing locally (not downloaded, or no access) | Tool error: "This image isn't available on this computer." |
| Decode failure or unsupported format | Tool error naming the format |
| Map without a base image | Tool error suggesting `read_map` |
| Image too large after scaling, or the provider returns 413 | Retry once at half size, then a tool error |
| More than 20 images in the conversation | View tools return an error asking to start a new conversation; pasting is refused with the same message |
| Pasted file not an image, over 16 MiB, or a fifth image | Refused in the chat box with a message; nothing is sent |
| Aborted while rendering | The render is dropped; no partial image is sent |

Image tool lines in the chat show a thumbnail of exactly what was sent; clicking it opens it larger.

## Prompt and MCP

- The world prompt adds:
  - put related changes in one answer;
  - read a map (`read_map`, or `view_map` when images are available) before proposing pins;
  - prefer `propose_fields` and `propose_page` to full-file edits;
  - take x/y from the grid labels on `view_map`;
  - never claim a change was made; it is proposed.
- The text about view tools is included only when the model can see images.
- MCP gets every new tool. View tools return MCP `image` content items (`{ type: 'image', data, mimeType }`) next to the text. Battle maps and propose tools keep their 8a/8c permission rules.

## Testing

Unit tests (`packages/ai`, real `WorldStore` on disk):
- Each operation's validation, preview and apply.
- Staleness checks.
- Dependency skipping and `ref` resolution.
- Partial accept.
- Migration of 8a proposals.
- Pin validation, including duplicate pins within a set.
- Both adapters' image encoding.
- The text-only retry and the 20-image budget.
- `[[Name]]` preprocessing, including code spans and fences.

Desktop e2e (fake provider):
- A Markdown table renders, and `<script>` appears as text.
- A change set with a rename, a trash and a new entity plus its pin: drag the pin, accept selected, then check the world.
- `view_map` sends an image part and shows a thumbnail.
- A pasted image is sent with the message.
- A provider rejecting images triggers the text-only retry and note.

Manual:
- A live Anthropic model reads a real map and proposes pins.
- A text-only Ollama model shows the fallback.

## Decisions

- Every change stays a proposal; change sets with per-operation accept replace single proposals (chosen over grouped single proposals and over whole-file proposals).
- Pins are positioned by the model from a grid drawn on the image, and adjusted by dragging in the preview.
- Images the model can see: maps with pins, entity images, battle maps, pasted images.
- Markdown renders in messages only; the input stays plain text; web links are copyable, not followed.
