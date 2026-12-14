# WorldStack Visual Design — Spec

Date: 2026-12-14
Status: Approved in brainstorming
Builds on: [Foundation spec](2026-12-14-worldstack-foundation-design.md) §7 (Radix + Tailwind, own components, CSS-variable tokens)

## Direction: the Illuminated Codex

WorldStack looks like a well-kept illuminated manuscript: warm paper, carved-capital titles, vermilion ink, gold ornament. It is atmospheric, not ornamental for its own sake: interface chrome stays legible and quiet, and the decoration lives in titles, dividers, frames, and the logo.

**Explicitly excluded:** drop caps / large decorated first letters in prose.

## Typography

| Role | Font | Use |
|---|---|---|
| Titles | **Cinzel** 500–700 | Entity titles, world name, section headings in prose, infobox title, wordmark |
| Prose | **Lora** regular + italic | Entity body text, descriptions, field values that are long text |
| Interface | **Inter** 400–600 | Sidebar items, field labels, buttons, tabs, menus, status text, small caps labels |

- All three are OFL-licensed and bundled with the app (no network font loading).
- Cinzel is capitals-only: use it **only** for titles and headings. Never for lists, links, chips, or anything that must stay compact; long names in narrow places use Inter.
- Type labels (e.g. "CHARACTER", sidebar section headers) are Inter, ~9–10px, uppercase, letter-spacing .14em, accent colour.
- Prose: Lora ~15px, line-height 1.6–1.65, max line length ~70ch.

## Palette: Vermilion & Gold

Tokens are CSS variables on `:root`; dark mode redefines them. Light is the default; dark follows the OS setting with a manual override.

| Token | Light | Dark (oxblood) | Use |
|---|---|---|---|
| `--bg` | `#f1e6cf` | `#1e1512` | Page background (paper) |
| `--surface` | `#eadcbf` | `#18100d` | Sidebar, rail, tab strip |
| `--surface-raised` | `#ece0c6` | `#2a1d18` | Infobox, popovers, dialogs |
| `--ink` | `#2b2118` | `#ecdfc8` | Main text |
| `--ink-soft` | `#4a3d30` | `#d6c7ae` | Prose on dark, secondary text |
| `--muted` | `#6e5a40` | `#9a8670` | Field labels, metadata |
| `--border` | `#d9c9a8` | `#3a2a22` | Rules, dividers |
| `--frame` | `#c9b38a` | `#5a4433` | Double-rule frames |
| `--accent` | `#9a2f1f` | `#e0715a` | Links, active item, type labels |
| `--accent-strong` | `#9a2f1f` | `#d4614a` | Primary button fill |
| `--on-accent` | `#f7eedc` | `#1e1512` | Text on primary buttons |
| `--gold` | `#b8964f` | `#a8874a` | Ornaments (✦), dividers, logo gilding |

Checked against WCAG AA: every text pair above is at least 4.5:1 on `--bg`, `--surface` and `--surface-raised` (lowest: light `--muted` on `--surface`, 4.84:1; dark `--on-accent` on `--accent-strong`, 4.79:1). `--gold` and `--frame` are decorative only and must never carry text or meaning (light `--gold` is 2.3:1). Mockup values `#7a6548` and `#c4503a` were adjusted to pass.

## Texture & ornament

- **Paper texture:** a subtle dot grain on `--bg` (CSS radial-gradient, ~6px pitch, barely visible). Off when "reduce transparency/motion" style accessibility settings are on, and never behind long prose at a strength that hurts reading.
- **Divider:** `— ✦ —` in `--gold` under centered titles; `✦ ─────` under left-aligned titles.
- **Frames:** 3px double rule in `--frame` around the infobox and as the sidebar edge.
- **Active marker:** `❧` before the active entity in the navigator.
- Ornament is used in titles, frames, and dividers only; buttons, inputs, menus, and tabs stay plain.

## Layout modes

Tabs (open entities) exist in every mode; switching modes never closes anything.

| Mode | Arrangement | When |
|---|---|---|
| **Normal** | Navigator (left) · page · companion panel (right: Links / AI / Proposals). Both sides collapsible. | Default |
| **Spread** | Two facing pages, each with its own tab strip; navigator shrinks to the icon rail; companion panel becomes an overlay. Page gutter has a soft inner shadow like a book spine. | Reading or comparing two entities |
| **Compact** | Icon rail + tab strip + one page; navigator, search, AI, and proposals open as overlays (also via ⌘K). | Small windows, laptops |

**Switching:** manual switcher in the title bar plus keyboard shortcuts, and smart triggers:
- Shift-click a link, or drag a tab to the right edge → Spread with that entity on the right page.
- Window narrower than the Normal minimum → Compact automatically; widening returns to the previous mode.
- The last chosen mode is remembered per world.

**Navigator (Normal mode):** world name in Cinzel; search field (⌘K); entities grouped by type with counts; groups collapsible.

**Companion panel:** tabs for Links (mentioned in / links to), AI chat, Proposals (with pending count badge).

**Presence:** collaborators' avatars and "edited N ago" sit at the top right of the page header (Normal) or tab strip (Compact).

## Entity page: Codex infobox

- **Left column (prose):** type label → Cinzel title → `✦ ─────` divider → Lora body. Body headings (History, Personality…) are Cinzel with a thin bottom rule.
- **Right column (infobox):** framed with the double rule on `--surface-raised`; portrait image at top (from the type's first `image` field, if any); entity name in Cinzel; all fields as a label/value grid (labels Inter `--muted`, values Inter `--ink`, links `--accent`).
- Infobox width ~190–240px. In Spread mode and in Compact mode below a width threshold, the infobox moves above the prose, full-width.
- Empty fields are hidden in read view and shown in edit view.

## Logo: Historiated W (concept 3a)

A Cinzel **W** in cream on a vermilion square, a darker vermilion mountain range behind the letter, a thin gold inner frame, and a gold ✦ in the top-right corner. Wordmark: "WorldStack" in Cinzel 600, letter-spacing .08em.

- Concept file: [`docs/brand/logo-concept.svg`](../../brand/logo-concept.svg).
- App icon: rounded square, mountains clipped to the corners, gold frame dropped at small sizes.
- Dark variant: `#c4503a` panel with a dark letter (logo colours are fixed, not theme tokens).
- Before release, the final logo is redrawn with the W converted to outlines and simplified for 16px favicons.

## Out of scope here

- Visual design of feature modules (maps, timelines, family trees, graphs).
- Per-world themes (the token layer allows them; designing them is later).
- Icon set selection, motion/animation guidelines, onboarding screens.
