# WorldStack desktop

Run these commands from the repository root with Node 24+, pnpm, Rust and the Tauri 2 system dependencies. Linux needs WebKitGTK 4.1, GTK 3, D-Bus development files and a desktop file portal. Server sign-in needs an unlocked OS credential store (Secret Service on Linux).

```sh
pnpm install --frozen-lockfile
pnpm --filter @worldstack/desktop desktop
```

Choose **Create a world**, enter a name and select a directory. Worlds live in a hidden `.worldstack` directory. Opening a writable world makes a recovery snapshot. Close it with the W button. To restore, choose the source folder from **Recover a snapshot** and select a different destination.

Use Ctrl/Cmd K to search and Ctrl/Cmd 1–3 to change layout. Shift-click a navigator entry to compare two pages. Narrow windows switch to Compact. The date slider pins a private viewing date. **Return to campaign** resets it. **Advance Campaign 1 Day** advances the shared campaign from its current date. **Set Campaign Date** applies a pinned date or opens the date editor. Click the date to preview a date, edit weekdays and months, or add a calendar. Ordinary field edits correct the displayed value. Choose **Mark Change on Timeline** before entering a new historical value.

For sync, sign in before opening a local world and choose **Settings → Put online**. Use **Refresh** in the server section to list worlds and create single-use invitations. Use the same username to resume the window's saved session. Disconnect retains the session in the OS keychain. Sign out everywhere revokes all sessions. A downloaded world needs a verified role before it can be edited. A running session can keep editing offline. A rejected cache stays detached.

## Character and location fields

New worlds with starter types include the six 5e ability scores, current, maximum and temporary HP, Inventory links to Items and Relationships links to Characters. To add a shared status, open **Types → Character**, enter it under Status and choose **Add choice**.

Use **Class** to select one or more 5e classes. Add homebrew choices under **Types → Character**. **Gallery** accepts multiple images up to 16 MiB each and leaves the portrait unchanged. Removing an image detaches it from the gallery. To add a gallery to another type, create an image field with **Multiple images** enabled. Update sync servers and clients together before using these multi-value fields.

A Location has one Ruler (Character or Faction) and can link to multiple Maps. Click a linked map to open it. Place a pin separately to mark the location on the image.

Under **Types**, expand **Allowed types** below a link field to choose its targets. Leave all unchecked to allow any type. The starter fields use these defaults.

| Target types | Link fields |
| --- | --- |
| Faction | Character → Faction |
| Location | Character → Home, Location → Region, Faction → Headquarters, Item → Location, Event → Location |
| Character | Faction → Leader, Character → Relationships |
| Character or Faction | Location → Ruler, Item → Owner, Event → Participants |
| Item | Character → Inventory |
| Map | Location → Maps |

For existing starter worlds, open **Types**, select the type to update and choose **Update … defaults**. This matches standard names, restores missing default fields and choices, and reapplies link restrictions. Renamed fields remain separate. Existing values are kept and incompatible links show a warning.

## Interactive maps

Choose **Add map** or the **+** beside Maps, name the map and upload a PNG, JPEG or WebP up to 16 MiB. Choose an existing entity under **Place public pin**, then click the image. Select a map in the sidebar. Click a pin or an entity name to open the details panel. Click the map name on the canvas to edit its page. Use the expand buttons for a fullscreen view of the map or panel and Escape to return. Drag to pan, scroll to zoom and use **Fit map** to reset the view. Pins use the first public single-image field with a picture at the viewed date, then the first public gallery image, then the type icon. Changing dates keeps unchanged portraits in place. Drag a pin to reposition it. Right-click a pin to remove it without deleting the entity. Right-click an entity, tab or map for options including **Move to trash**. Restore deleted entries from **Settings → Trash**.

A pin or region linked to another Map opens it. Use the breadcrumbs to go back. New uploads larger than 2,048 pixels on either side are tiled at multiple zoom levels. The original stays available for thumbnails and the assistant. The image limit is 128 megapixels and 65,536 pixels per side.

Open **Layers & scale** to set pixels per unit, choose miles, km or a custom unit, and align a square or pointy-top hex grid. Cell size uses map units and offsets use image pixels. **Show grid** only changes your view. For example, at 10 pixels per km a 5 km cell spans 50 pixels.

Under **Draw**, choose a region, path, label or fog. Click the image to add points, then finish the feature. Regions need a linked entity and three points. Paths show distance and, with an optional speed in units per hour, journey time. Labels take one click. Use **Undo point** to correct a position or close the panel to cancel.

Use **Secret pin** or **GM only** before placing a secret. **Fog is a visual mask.** Players with access to the map receive its image and public features, including those beneath fog. Keep spoilers off the base image. **Lift fog** clears one polygon. **Reveal** shares a secret feature. Both default to everyone. In a synced world choose a player under **Reveal to** first to share only with them. Publish the map and share any linked entity first. Player snapshots stay fixed until you use **Update reveal**. Players can keep previously shared copies.

Update the server and clients together before using new layers. The Markdown mirror stores public scale, grid, shapes and pins in the map’s `.map.json` sidecar. GM-only features and individual reveals stay out of the sidecar.

## Procedural terrain

On an empty map, open **Generate terrain**. Choose a template or use **Sketch** to paint land and erase sea. Set a seed, size, roughness, sea level and latitude range. Enable hydraulic erosion for more weathered slopes. **Create terrain** saves the result as the map base. Keep the same seed, settings and sketch to reproduce it.

Open **Terrain** to switch between Atlas and Natural styling. Hover to inspect elevation, biome, temperature and annual rainfall. Use **Layers & scale** for the grid and measurements. Wind, temperature and humidity change the whole map. **World biomes** changes the names, colors and climate thresholds across all terrain maps in this world.

Use **Raise**, **Lower**, **Smooth**, **Flatten** or **Roughen** to sculpt. Flatten samples the first point. **Biome** overrides the climate classification on land and **Clear biome** restores it. Release the pointer to recompute rivers, lakes and climate. Return to **Explore** or close Terrain to pan. To keep a river or lake as a public map feature, select **Promote**, choose an entity and click the water. A river follows the channel downstream from the click. The feature takes the entity’s name and keeps its geometry through later terrain edits.

Everyone who can see a map can access its terrain, including areas under fog. The map sidecar includes the base asset reference, climate settings and brush strokes. Keep the world assets with it. AI image inspection and nested-map picture previews require an uploaded image.

## Battle maps

Battle maps are for the GM's screen. Choose **+** beside **Battle maps** in the navigator, name the map and upload a PNG, JPEG or WebP up to 16 MiB. Pick a square or hex grid and set the cell size, offset and feet per cell until the grid lines up with the image. Type a token label, choose its size, colour and an optional linked entity, choose **Place token** and click the map. Drag tokens to move them; they snap to the grid. Click a linked token to open its entity. Remove tokens from the token list.

Battle maps are stored in this world's database on this computer only. They are not synced, not written to the Markdown mirror and not shown to players. Snapshots include them. When a GM syncs, the image file is uploaded with the world's other images, but only GMs can download it.

## Assistant

Open **Settings → World → Assistant** and choose a provider: Anthropic, OpenAI, or a local server such as Ollama (`http://localhost:11434/v1`) or LM Studio (`http://localhost:1234/v1`). The API key is kept in your system keychain and never leaves the desktop process except in requests to the endpoint you entered; changing the provider or endpoint asks for the key again. The assistant is off until configured.

Press **Ctrl+Space** or the assistant button to ask about your world. It searches and reads your entities and their dated history before answering, and links the entities it names. It cannot change anything: when you ask for changes, everything it proposes in one answer arrives as one change set in the **Proposals** tab: new entities and types, field and page edits, renames, moves to the trash and restores, and field changes on types. Each operation shows a diff. Tick the ones you want and press **Accept selected**, or **Accept all**; the rest stay pending. If the entity changed since, the diff shows the merged result. Proposals are kept on this computer only. Players' assistants can read but not propose. Answers are formatted (headings, lists, tables, code); web links show their address with a **Copy link** button instead of opening.

It can read your maps and propose pins, including pins for entities it proposes in the same answer. The proposal shows the map with existing pins dimmed and the new ones highlighted; drag a pin (or use the arrow keys) to adjust it before accepting. Pins are visible to players in a synced world.

Models that can see images look at your maps (with pins and a coordinate grid drawn on), portraits, battle maps and images you attach (paste, drop or the attach button; up to 4 per message and 20 per conversation). Each image the model saw shows as a thumbnail. If a model can't read images it gets a text note instead and **This model can see images** is switched off for it in Assistant settings.

To use another AI app instead, turn on **Use your own AI app (MCP)** for the world. WorldStack then serves the same tools at `http://127.0.0.1:<port>/mcp` while the world is open, protected by the token shown. Requests from web pages are refused.

### D&D rules reference

Under **Assistant → D&D rules reference**, get the book list from Open5e and download the books you want. They are stored once on this computer for every world. Only the 2024 SRD (SRD 5.2) is switched on after its first download; switch others on per book. Rules answers cite their source as chips you can click to read the text. When the enabled books don't cover something, for example rules only in the Player's Handbook, the assistant says so and labels any suggested ruling **Not RAW**. Turn the knowledge base off with **Use the D&D knowledge base**.

SRD 5.1 and SRD 5.2 are © Wizards of the Coast LLC under CC-BY 4.0; other books are © their publishers under the licences shown with each book.

### At the table

Set up the party under **Assistant → Party** (characters and levels; a number field named Level on the character is used when present). Type what you need and press **Create** (Ctrl+Enter) instead of **Ask**:

- "The party went somewhere I didn't expect, I need a fight." The assistant reads the place, picks monsters from your enabled rules books, balances them against the party with the SRD 5.2 XP budget, and shows an encounter card with tactics, terrain, a twist and its difficulty. **Place on battle map** copies the battle map it chose (tag your battle maps so it can pick) with the creatures placed as tokens linked to their stat blocks.
- "I need something to stall them." You get an NPC card with a look, a voice, a want, a secret and a way to keep the party busy. **Keep** saves it as an entity that starts secret.
- "Is this encounter fair?" and "Is this item too strong?" get the budget numbers and warnings, or a comparison with items of the same rarity.

Every result is built around random facts from your world and an inspiration prompt drawn by the app, and avoids the names, monsters and twists of your last 30 results. **Reroll** draws again; type a nudge first to steer it.

## Markdown mirror

An open world is written out as Markdown next to its `.worldstack` folder: `<Type>/<Name>.md` for each entity, `Map/<Name>.map.json` for map pins, and `_types/<Type>.yaml` for reference. Edits to those files are imported when the window regains focus and every 5 seconds. A new `.md` file in a type folder creates an entity. Deleting a file moves its entity to the trash. Renaming a file renames the entity. A file that can't be imported stays as you wrote it, and the footer shows "N Markdown files not imported" (hover for the reasons). The format is in [Plan 7](../../docs/superpowers/plans/2026-12-15-plan-7-markdown-mirror.md#file-format).

## Verification

```sh
pnpm typecheck
pnpm test
pnpm --filter @worldstack/desktop exec playwright install chromium
pnpm --filter @worldstack/desktop e2e
GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 NATIVE=1 xvfb-run -a pnpm --filter @worldstack/desktop e2e
pnpm --filter @worldstack/desktop bundle --debug --bundles deb
```

Set `CHROMIUM` to an existing Chromium executable to skip the browser install. The browser test injects the Node storage adapter into an isolated page. The native test uses real SQLite and the Tauri webview with temporary directories and a substitute credential store. It starts a disposable loopback server and exercises registration, upload, invitation, download and a live role downgrade. Native tests need a display and can also run without Xvfb on a graphical desktop.

Advanced calendar rules use the core calendar JSON format. When a passage is hidden the body is read-only to protect it during edits. The desktop currently uses one world per process. Native menus, automatic updates, presence, general server administration and deep links are outside this build.

## Secrets and reveals

Upgrade the sync server first. Update every GM client before enabling the folder mirror. Older clients may import a `:::secret` section as public text. Keep GM folders private. Type names, field labels and definitions remain public, including the GM-only flag.

Worlds from before Plan 9 kept GM-only field values in the public page (the mirror's `gm:` block and assistant imports wrote them there), so synced players' devices may already hold them. The first time a GM opens such a world with write access (in a synced world, once sync is online and idle), the app moves those values into the GM documents once and records that in `gm-index`. Players stop seeing them, but copies they already received stay on their devices.

Existing public pages stay public. New pages, file imports and kept NPCs start secret. **Reveal to everyone** publishes the page. Publish a GM field or selected GM prose separately. **View as** opens a read-only preview. Local worlds can preview a Viewer and publish to everyone.

In synced worlds, share an entity snapshot before sending its private fields to a player. Use **Update reveal** to refresh changed entity or field snapshots. Text is a one-time copy. Image permissions stay separate, so media can be unavailable. Player exports put snapshots in a write-only `:::known` block. Removing a reveal or making a page secret again cannot erase copies already delivered.

## Player characters and notes

In a synced world, a GM or owner opens an entry and ticks the current players under **Played by**. Players then see their characters in a **Your characters** group at the top of the navigator, also in **View as**, and can edit those pages (not GM-only text). On a secret entry the assignment takes effect when it is published. Players who left the world cannot be chosen.

**Notes** (owner, GM and players; not Viewers or previews) are private to their author. Unsynced worlds keep them locally as `notes/local`. **GM can read my notes** is off by default; turning it on lets managers open them read-only from the navigator under your username, and turning it off closes them again. Consent is always read from the server, never from a cached copy, but a GM who already read shared notes may keep a copy. Notes are excluded from the assistant, the Markdown mirror, search and backlinks.

Browser e2e (`pnpm --filter @worldstack/desktop e2e`) starts a temporary loopback server with an in-memory keychain and the page's own `fetch`; the Tauri build is unchanged.

## Sessions, Run and Journal

Open **Sessions** in the navigator and choose **New session**. The Session type installs on first use, numbers itself as the highest live session plus one, and defaults the editable Real date to today. A session is public from the start: its body is the **Recap** and its GM section is **Prep**. **Run** (GM only) puts Prep on the left with its mentions beside it. Clicking a mention opens the page in a facing Spread, and Run stays in the left tab. Scratch holds table notes.

Press Ctrl+Shift+N while Run is open for **Quick NPC**. The NPC starts secret and is mentioned in Scratch by id; **Reveal to everyone** is one click. Names you type in Scratch become public text. **End session** asks for confirmation because Scratch is appended to the public Recap immediately and a heading is added to the **Journal**. Afterwards you may advance the campaign date, parsed with the world calendar. It must be later than the current date. Skipping or a date error never repeats Finish. Players with write access can edit the Journal; Viewers read it.
