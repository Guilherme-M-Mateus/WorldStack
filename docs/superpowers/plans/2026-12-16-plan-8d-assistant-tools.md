# Plan 8d — Assistant tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the assistant real entity management (change sets of field, page, rename, trash, restore and type changes), pin placement on maps, image viewing (maps, entity images, battle maps, pasted images), and Markdown in the chat.

**Architecture:** `packages/ai` replaces single proposals with change sets: a list of typed operations that are validated and previewed against a copy of the world (`changes/engine.ts`) and applied one by one when the GM accepts. Images are a new message part. Both adapters encode them, and the agent loop enforces the image budget and the text-only fallback. View tools ask an `ImagePort` to draw. `packages/ui` implements that port on an `OffscreenCanvas` (`vision.ts`), renders chat Markdown (`markdown.tsx`), and shows change sets with a draggable pin preview (`pin-preview.tsx`). The Rust side is unchanged: images travel inside the request body that `ai_stream` already forwards.

**Tech Stack:** TypeScript, Yjs, Vitest, React 19, `react-markdown` 10 + `remark-gfm` 4 (new), `OffscreenCanvas`/`createImageBitmap`, Playwright.

Design: [Plan 8d design](../specs/2026-12-16-plan-8d-assistant-tools-design.md). Every task's code was built and run in a scratch copy of `main` before this plan was written. The test counts below are from that run, and each phase boundary passed `pnpm typecheck`, the `packages/ai` tests and the desktop e2e on its own.

---

## Decisions (deviations from the design are marked)

- **Every change stays a proposal.** Change sets replace 8a proposals; pending 8a proposals are read as one-operation sets (`listChangeSets`).
- **One change set per answer.** `toolsFor` creates a `changeSetWriter` per call, and the chat calls it once per `runAgent`. MCP calls it once per request. Every propose tool takes a list.
- **Operations can refer to entities created earlier in the same set** with `ref:eN`. Visibility checks treat those as visible, because the navigator's filter only knows entities that already exist (Task 4 is the regression test).
- **`list_trash` is only for users who can edit.** Trashed names can be spoilers, and only editors can restore. *(Deviation: the design listed it as a plain read tool.)*
- **Permissions at accept time:** `edit`, `fields`, `page`, `pins` and `image` need `ctx.can(entityId)` (the map's id for `pins`). Everything that changes the index needs `ctx.can()`.
- **Results of a fully accepted set stay visible** until the Proposals tab is left. Otherwise the set disappears with its card before the GM can read the results.
- **Pins:** the model positions them from `read_map` and the `view_map` grid. The GM adjusts by dragging, or with the arrow keys on a focused pin (Shift moves 0.05). Drops are saved into the stored set with `setPinPosition`. `list_maps` and `read_map` count only pins of visible entities.
- **Pasted images are stored as assets when the message is sent**, so `propose_image` can refer to them. *(Deviation: the design stored them when the proposal is accepted.)* Proposal rows are capped at 1 MB, below a 16 MiB original. A manager's sync uploads every local asset, so the original of a rejected proposal still reaches the GM's server. Players cannot download it, because downloads need a referencing entity.
- **Text-only fallback:** when a provider rejects images, the rest of that run sends every image, earlier ones included, as the note "[image omitted: this model cannot read images]". The stored history is unchanged. The per-provider-and-model "This model can see images" switch is turned off, and the chat says so. Models with it off do not get the `view_*` tools.
- **OpenAI-compatible bodies** join a user turn's text parts with a blank line (the message, then image notes). Tool-result images follow the tool messages in one extra user message.
- **`view_image` on dated image fields** uses the campaign date, falling back to the latest entry.
- **Markdown:** `react-markdown` escapes raw HTML, since there is no `rehype-raw`. `urlTransform` keeps only `entity:`, `rule:` and `http(s):` links. `http(s)` links render as text with the address and a **Copy link** button. Images in Markdown render their alt text and are never loaded.

## File structure

| File | Responsibility |
|---|---|
| Create `packages/ai/src/markdown.ts` | `linkEntities`: `[[Name]]` → `[Name](entity:Name)` outside code |
| Create `packages/ai/src/changes/ops.ts` | `Op` union, `isOp`, `previewOp`, `applyOp` |
| Create `packages/ai/src/changes/engine.ts` | `execute` (apply one op), `draft` (replay ops on a copy for previews and validation) |
| Create `packages/ai/src/changes/sets.ts` | `ChangeSet`, storage, migration of 8a proposals, `applyChangeSet`, `remainingOps`, `changeSetWriter`, `setPinPosition` |
| Create `packages/ai/src/changes/image.ts` | Image field values for `view_image` and the `image` op |
| Create `packages/ai/src/image-size.ts` | `imageSize` from PNG, JPEG, WebP and GIF headers |
| Delete `packages/ai/src/proposals.ts`, `packages/ai/test/proposals.test.ts` | Replaced by `changes/*` |
| Modify `packages/ai/src/{types,agent,anthropic,openai,mcp,world-tools,prompts,index}.ts`, `src/table/tools.ts` | Image parts, budget and fallback; new tools; prompt |
| Create/modify `packages/ai/test/*.test.ts` | Unit tests |
| Create `packages/ui/src/markdown.tsx` | `ChatMarkdown` |
| Create `packages/ui/src/pin-preview.tsx` | `PinPreview` |
| Create `packages/ui/src/vision.ts` | `imagePort`, `shrink`, `attachment` |
| Modify `packages/ui/src/{assistant,table}.tsx`, `style.css`, `package.json` | Change-set cards, attachments, thumbnails, vision switch |
| Modify `apps/desktop/test/editor.spec.ts` | End-to-end steps per phase |
| Modify `apps/desktop/README.md`, `docs/HANDOFF.md` | Docs (end of each phase) |

## Branches and PRs

The design and this plan are on `feat/plan-8d-assistant-tools` (from `main`). Build each phase on its own branch, stacked, and open one PR per phase:

```bash
git switch -c feat/plan-8d-1-formatting feat/plan-8d-assistant-tools   # Tasks 1–2
git switch -c feat/plan-8d-2-change-sets                               # Tasks 3–5, from phase 1
git switch -c feat/plan-8d-3-pins                                      # Tasks 6–7, from phase 2
git switch -c feat/plan-8d-4-vision                                    # Tasks 8–10, from phase 3
```

Each PR targets the previous phase's branch (the first targets `main`), and its body lists any deviations from this plan. Don't push to `main`.

---

## Phase 1 — Formatting

### Task 1: Link entity names for Markdown

**Files:**
- Modify: `packages/ai/src/index.ts`
- Create: `packages/ai/src/markdown.ts`
- Create: `packages/ai/test/markdown.test.ts`

A pure function in `packages/ai` (which has a test runner; `packages/ui` does not) rewrites `[[Name]]` as a Markdown link outside code spans and fenced blocks. Names containing brackets or line breaks are left alone. An unclosed fence (an answer still streaming) keeps the rest as code. The index export is part of this task, so the UI can import it in Task 2.
---

- [ ] **Step 1: Write the tests**

Create `packages/ai/test/markdown.test.ts`:

````ts
// packages/ai/test/markdown.test.ts
import { expect, it } from 'vitest';
import { linkEntities } from '../src/markdown.js';

it('links entity names outside code', () => {
  expect(linkEntities('Ask [[Aria]] about [[Old Tom (smith)]].')).toBe(
    'Ask [Aria](entity:Aria) about [Old Tom (smith)](entity:Old%20Tom%20%28smith%29).',
  );
  expect(linkEntities('[[A [b]]]')).toBe('[[A [b]]]');
  expect(linkEntities('[[Back\\slash]]')).toBe('[Back\\\\slash](entity:Back%5Cslash)');
});

it('leaves code spans and fenced blocks alone', () => {
  expect(linkEntities('`[[x]]` and ``a ` [[y]]`` then [[z]]')).toBe('`[[x]]` and ``a ` [[y]]`` then [z](entity:z)');
  expect(linkEntities('```\n[[x]]\n```\n[[z]]')).toBe('```\n[[x]]\n```\n[z](entity:z)');
  expect(linkEntities('~~~~md\n[[x]]\n~~~\n[[y]]\n~~~~\n[[z]]')).toBe('~~~~md\n[[x]]\n~~~\n[[y]]\n~~~~\n[z](entity:z)');
  // An unclosed fence (still streaming) keeps the rest as code.
  expect(linkEntities('```\n[[x]]')).toBe('```\n[[x]]');
});
````

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/markdown.test.ts`
Expected: FAIL (the code under test does not exist yet).

- [ ] **Step 3: Implement**

Change `packages/ai/src/index.ts`:

````diff
--- a/packages/ai/src/index.ts
+++ b/packages/ai/src/index.ts
@@ -24,3 +24,4 @@ export * from './table/cards.js';
 export * from './table/history.js';
 export * from './table/party.js';
 export * from './table/tools.js';
+export * from './markdown.js';
````

Create `packages/ai/src/markdown.ts`:

````ts
// packages/ai/src/markdown.ts
// Names cannot contain brackets or line breaks.
const TOKEN = /(`+)[^]*?\1|\[\[([^[\]\n]+)\]\]/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Rewrites [[Name]] as [Name](entity:Name) outside code, so a Markdown renderer can show entity links. */
export function linkEntities(md: string): string {
  let fence = '';
  return md
    .split('\n')
    .map((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length).trim()) fence = '';
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return line.replace(TOKEN, (all, _ticks, name?: string) =>
        name === undefined
          ? all
          : `[${name.replace(/[[\]\\]/g, '\\$&')}](entity:${encodeURIComponent(name).replace(/[()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())})`,
      );
    })
    .join('\n');
}
````

- [ ] **Step 4: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 11 files, 45 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add packages/ai/src/index.ts packages/ai/src/markdown.ts packages/ai/test/markdown.test.ts
git commit -m "feat(ai): link entity names for Markdown rendering

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Markdown in chat messages

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`
- Modify: `packages/ui/package.json`
- Modify: `packages/ui/src/assistant.tsx`
- Create: `packages/ui/src/markdown.tsx`
- Modify: `packages/ui/src/style.css`

First add the dependencies:

```bash
pnpm --filter @worldstack/ui add react-markdown@^10.1.0 remark-gfm@^4.0.1
```

`ChatMarkdown` replaces the old `Rich` component. Assistant and user lines become `<div>`s, because Markdown produces block elements that cannot sit inside `<p>`. Tool lines and notes stay plain paragraphs.

- [ ] **Step 1: Implement**

Change `packages/ui/package.json`:

````diff
--- a/packages/ui/package.json
+++ b/packages/ui/package.json
@@ -21,6 +21,8 @@
     "leaflet": "1.9.4",
     "react": "^19",
     "react-dom": "^19",
+    "react-markdown": "^10.1.0",
+    "remark-gfm": "^4.0.1",
     "yjs": "^13.6.33"
   },
   "devDependencies": {
````

Change `packages/ui/src/assistant.tsx`:

````diff
--- a/packages/ui/src/assistant.tsx
+++ b/packages/ui/src/assistant.tsx
@@ -7,6 +7,7 @@ import {
   type Preview, type Proposal, type ProviderKind, type ProviderStatus, type Tool,
 } from '@worldstack/ai';
 import { Icon } from './icon.js';
+import { ChatMarkdown } from './markdown.js';
 import type { Context } from './workspace.js';
 import { RulesSettings } from './rules.js';
 import { CardView, PartySettings, seedsFor, useTable } from './table.js';
@@ -30,25 +31,6 @@ export function toolsFor(ctx: Context, author: string, onProposal?: () => void):
   });
 }
 
-/** Renders [[Name]] as entity links and [label](rule:id) as citation chips. */
-function Rich({ ctx, text, openRule }: { ctx: Context; text: string; openRule?: (id: string) => void }) {
-  const out: React.ReactNode[] = [];
-  const pattern = /\[\[([^\]]+)\]\]|\[([^\]]+)\]\(rule:([a-z0-9_-]+)\)/g;
-  let last = 0;
-  for (const m of text.matchAll(pattern)) {
-    out.push(text.slice(last, m.index));
-    if (m[1]) {
-      const target = ctx.entries.find((e) => e.name === m[1]);
-      out.push(target ? <button key={m.index} className="link" onClick={() => ctx.visit(target.id)}>{m[1]}</button> : m[1]);
-    } else {
-      out.push(<button key={m.index} className="cite" title="Show the source" onClick={() => openRule?.(m[3]!)}>{m[2]}</button>);
-    }
-    last = m.index! + m[0].length;
-  }
-  out.push(text.slice(last));
-  return <>{out}</>;
-}
-
 const describe = (name: string, input: unknown) => {
   const i = (input ?? {}) as Record<string, unknown>;
   return `${name.replace(/_/g, ' ')}${i.query ? ': ' + String(i.query) : i.id ? ': ' + String(i.id) : ''}`;
@@ -159,7 +141,11 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
                     reroll={(nudge) => send(`${l.request}\nMake a different one from "${l.card.kind === 'npc' ? l.card.name : l.card.title}".${nudge ? ' ' + nudge : ''}`, 'create')}
                   />
                 ) : (
-                  <p key={i} className={l.kind}>{l.kind === 'assistant' ? <Rich ctx={ctx} text={l.text} openRule={openRule} /> : l.text}</p>
+                  l.kind === 'assistant' || l.kind === 'user' ? (
+                    <div key={i} className={l.kind}><ChatMarkdown ctx={ctx} text={l.text} openRule={openRule} /></div>
+                  ) : (
+                    <p key={i} className={l.kind}>{l.text}</p>
+                  )
                 ),
               )}
             </div>
````

Create `packages/ui/src/markdown.tsx`:

````tsx
// packages/ui/src/markdown.tsx
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { linkEntities } from '@worldstack/ai';
import type { Context } from './workspace.js';

// Everything else is dropped: following a link inside the webview would leave the app.
const SAFE = /^(entity|rule|https?):/i;

/** A chat message as Markdown. Raw HTML stays text (no rehype-raw); images are not loaded. */
export function ChatMarkdown({ ctx, text, openRule }: { ctx: Context; text: string; openRule?: (id: string) => void }) {
  const components: Components = {
    a({ href = '', children }) {
      if (href.startsWith('entity:')) {
        const name = decodeURIComponent(href.slice(7));
        const target = ctx.entries.find((e) => e.name === name);
        return target ? <button className="link" onClick={() => ctx.visit(target.id)}>{children}</button> : <>{children}</>;
      }
      if (href.startsWith('rule:'))
        return <button className="cite" title="Show the source" onClick={() => openRule?.(href.slice(5))}>{children}</button>;
      if (!href) return <>{children}</>;
      return (
        <span className="web-link">
          {children}
          {children !== href && <small> {href}</small>}{' '}
          <button title="Copy link" onClick={() => void navigator.clipboard.writeText(href)}>Copy link</button>
        </span>
      );
    },
    img: ({ alt }) => <>{alt}</>,
    table: ({ children }) => <div className="scroll"><table>{children}</table></div>,
    pre: ({ children }) => <pre className="scroll">{children}</pre>,
  };
  return (
    <div className="md">
      <Markdown remarkPlugins={[remarkGfm]} components={components} urlTransform={(url) => (SAFE.test(url) ? url : '')}>
        {linkEntities(text)}
      </Markdown>
    </div>
  );
}
````

Change `packages/ui/src/style.css`:

````diff
--- a/packages/ui/src/style.css
+++ b/packages/ui/src/style.css
@@ -1593,3 +1593,23 @@ dialog[open]::backdrop {
 .assistant .card input[aria-label='Nudge'] { flex: 1; min-width: 10em; }
 .assistant .rating { font-size: 13px; }
 .assistant .rating.beyond-high, .assistant .rating.high { color: #a3392f; }
+
+/* Chat Markdown (plan 8d) */
+.assistant .md { min-width: 0; overflow-wrap: anywhere; }
+.assistant .md > * + * { margin-top: 0.5em; }
+.assistant .md :is(h1, h2, h3, h4, h5, h6) { margin: 0.6em 0 0.2em; font-size: 1em; font-weight: 700; }
+.assistant .md h1, .assistant .md h2 { font-size: 1.1em; }
+.assistant .md :is(ul, ol) { margin: 0; padding-left: 1.4em; }
+.assistant .md li > p { margin: 0; }
+.assistant .md li:has(> input[type='checkbox']) { list-style: none; margin-left: -1.2em; }
+.assistant .md blockquote { margin: 0; padding-left: 10px; border-left: 3px solid var(--border); opacity: 0.85; }
+.assistant .md code { font-size: 0.9em; padding: 0 3px; border-radius: 4px; background: var(--surface); }
+.assistant .md pre { white-space: pre; padding: 8px; border-radius: 6px; background: var(--surface); }
+.assistant .md pre code { padding: 0; background: none; }
+.assistant .md hr { border: 0; border-top: 1px solid var(--border); }
+.assistant .md .scroll { max-width: 100%; overflow-x: auto; }
+.assistant .md table { border-collapse: collapse; font-size: 13px; }
+.assistant .md :is(th, td) { border: 1px solid var(--border); padding: 3px 6px; text-align: left; vertical-align: top; }
+.assistant .md th { background: var(--surface); }
+.assistant .md .web-link small { opacity: 0.7; overflow-wrap: anywhere; }
+.assistant .md .web-link button { padding: 0 6px; font-size: 11px; }
````

- [ ] **Step 2: Extend the desktop end-to-end test**

Change `apps/desktop/test/editor.spec.ts`:

````diff
--- a/apps/desktop/test/editor.spec.ts
+++ b/apps/desktop/test/editor.spec.ts
@@ -466,6 +466,19 @@ test('create, link, date, snapshot and reopen', async ({ page }) => {
     await expect(page.locator('.assistant .card h3')).toHaveText('Odo Brask');
     await click('Keep');
     await expect(page.getByLabel('Entity title')).toHaveValue('Odo Brask');
+    // Answers render as Markdown: tables with entity links, raw HTML as text, copyable web links.
+    replies = [
+      sse({ choices: [{ delta: { content: '| Who | Where |\n|---|---|\n| **[[Aria]]** | Keep |\n\n<script>window.hacked = 1</script>\n\nSee https://example.com' }, finish_reason: 'stop' }] }),
+    ];
+    await page.getByLabel('Ask the assistant').fill('Table please');
+    await page.getByLabel('Ask the assistant').press('Enter');
+    const answer = page.locator('.log div.assistant .md').last();
+    await expect(answer.locator('td').first()).toHaveText('Aria');
+    await expect(answer).toContainText('<script>window.hacked = 1</script>');
+    expect(await page.evaluate(() => (window as any).hacked)).toBeUndefined();
+    await expect(answer.getByTitle('Copy link')).toBeVisible();
+    await answer.locator('td .link', { hasText: 'Aria' }).click();
+    await expect(page.getByLabel('Entity title')).toHaveValue('Aria');
     await page.getByTitle('Close world').click();
     expect(errors).toEqual([]);
   } finally {
````

- [ ] **Step 3: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 11 files, 45 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: 1 passed, 1 skipped (the native spec needs `NATIVE=1`).

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/test/editor.spec.ts packages/ui/package.json packages/ui/src/assistant.tsx packages/ui/src/markdown.tsx packages/ui/src/style.css pnpm-lock.yaml
git commit -m "feat(ui): Markdown in chat messages (plan 8d phase 1)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Manual check (phase 1)**

Run `pnpm --filter @worldstack/desktop desktop`. Ask a live model for "a table of the factions and their leaders, then a short list of hooks". Confirm the table, the bold text and the lists render, `[[Name]]` links open entities, and a rules citation chip still opens its source.

- [ ] **Docs and PR (phase 1)**

In `apps/desktop/README.md`, add to the end of the "Assistant" section's second paragraph: "Answers are formatted (headings, lists, tables, code); web links show their address with a **Copy link** button instead of opening." Then run `graphify update .` if it is installed, commit (`docs: chat formatting (plan 8d phase 1)`), push `feat/plan-8d-1-formatting` and open its PR against `main`.

---

## Phase 2 — Change sets and entity management

### Task 3: Change sets, entity management tools and prompt

**Files:**
- Create: `packages/ai/src/changes/engine.ts`
- Create: `packages/ai/src/changes/ops.ts`
- Create: `packages/ai/src/changes/sets.ts`
- Modify: `packages/ai/src/index.ts`
- Modify: `packages/ai/src/prompts.ts`
- Delete: `packages/ai/src/proposals.ts`
- Modify: `packages/ai/src/world-tools.ts`
- Create: `packages/ai/test/changes.test.ts`
- Modify: `packages/ai/test/prompts.test.ts`
- Delete: `packages/ai/test/proposals.test.ts`
- Modify: `packages/ai/test/world-tools.test.ts`

`proposals.ts` is replaced by `changes/`.
- `engine.ts` holds the shared logic. `execute` applies one operation to a store (the real `WorldStore`, or the copy built by `draft`). `draft` replays operations on a copied index and lazily copied entity docs, so previews and tool validation never touch the world.
- `applyChangeSet` pre-checks `entity`, `fields` and `edit` operations on a fresh draft before applying them, because mirror imports can partly succeed.
- `world-tools.ts` keeps the current change set per `worldTools` instance (`pending()` replays it), so later calls in the same answer see earlier proposals.
---

- [ ] **Step 1: Write the tests**

Create `packages/ai/test/changes.test.ts`:

````ts
// packages/ai/test/changes.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { lineDiff } from '../src/diff.js';
import { applyOp, isOp, previewOp, type Op } from '../src/changes/ops.js';
import { applyChangeSet, changeSetWriter, dropChangeSet, isChangeSet, listChangeSets, previewChangeSet, remainingOps, saveChangeSet } from '../src/changes/sets.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function world() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const w = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(w.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Title', kind: 'text' }] });
  const doc = await w.createEntity(person.id, 'Velk');
  const id = C.entityMeta(doc).id;
  const read = () => w.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(w.index), d, true));
  return { w, person, id, read };
}
const meta = { id: 'set', created: 1, author: 'chat', note: '' };

it('diffs lines', () => {
  expect(lineDiff('a\nb\nc', 'a\nc\nd')).toEqual([
    { op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: ' ', text: 'c' }, { op: '+', text: 'd' },
  ]);
  expect(lineDiff('', 'x')).toEqual([{ op: '+', text: 'x' }]);
});

describe('changes', () => {
  it('previews an edit without changing the world, then applies it', async () => {
    const { w, id, read } = await world();
    const base = await read();
    const proposed = base.replace('name: Velk', 'name: Baron Velk').replace('---\n', '---\nTitle: Baron\n') + '\nRules the marsh.\n';
    const p: Op = { id: 'p1', kind: 'edit', entityId: id, base, proposed };
    expect(isOp(p)).toBe(true);
    const preview = await previewOp(w, { ...meta, ops: [] }, p);
    expect(preview).toMatchObject({ title: 'Edit Velk', stale: false, problems: [] });
    expect(preview.diff.filter((l) => l.op === '+').map((l) => l.text)).toEqual(
      expect.arrayContaining(['Title: Baron', 'name: Baron Velk', 'Rules the marsh.']),
    );
    expect(await read()).toBe(base);
    expect(C.getEntry(w.index, id)?.name).toBe('Velk');
    expect(await applyOp(w, p, new Map())).toEqual([]);
    expect(C.getEntry(w.index, id)?.name).toBe('Baron Velk');
    expect(await read()).toContain('Rules the marsh.');
    await w.close();
  });

  it('saves an accepted edit to an entity that is not open', async () => {
    const { w, id, read } = await world();
    const base = await read();
    await w.close();
    const again = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
    const p: Op = { id: 'p0', kind: 'edit', entityId: id, base, proposed: base + '\nKept.\n' };
    expect(await applyOp(again, p, new Map())).toEqual([]);
    await again.close();
    const last = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
    expect(await last.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(last.index), d, true))).toContain('Kept.');
    await last.close();
  });

  it('marks stale edits and keeps changes made since', async () => {
    const { w, person, id, read } = await world();
    const base = await read();
    await w.withEntity(id, (d) => C.setField(w.index, d, person.fields[0]!.id, 'Lord'));
    const p: Op = { id: 'p2', kind: 'edit', entityId: id, base, proposed: base + '\nA new line.\n' };
    expect((await previewOp(w, { ...meta, ops: [] }, p)).stale).toBe(true);
    await applyOp(w, p, new Map());
    const now = await read();
    expect(now).toContain('Title: Lord');
    expect(now).toContain('A new line.');
    await w.close();
  });

  it('creates entities and types, reports problems, and stores proposals locally', async () => {
    const { w, person } = await world();
    const entity: Op = { id: 'p3', kind: 'entity', ref: 'e1', typeId: person.id, proposed: '---\nname: Mira\nTitle: Smuggler\n---\n\nKnows the tunnels.\n' };
    const bad: Op = { id: 'p4', kind: 'entity', ref: 'e1', typeId: person.id, proposed: '---\nname: Odo\nrank: 3\n---\n' };
    const type: Op = { id: 'p5', kind: 'type', def: { name: 'Ship', icon: 'book', color: '#123456', fields: [{ label: 'Crew', kind: 'number' }] } };
    expect((await previewOp(w, { ...meta, ops: [] }, bad)).problems).toEqual(['rank: no such field']);
    expect((await previewOp(w, { ...meta, ops: [] }, entity)).problems).toEqual([]);
    expect(C.listEntries(w.index).map((e) => e.name)).toEqual(['Velk']);
    await applyOp(w, entity, new Map());
    await applyOp(w, type, new Map());
    expect(C.listEntries(w.index).map((e) => e.name).sort()).toEqual(['Mira', 'Velk']);
    expect(C.listTypes(w.index).map((t) => t.name)).toContain('Ship');
    await saveChangeSet(w, { ...meta, id: 'p5', ops: [type] });
    await w.putLocal('proposal', 'junk', { kind: 'nope' });
    expect((await listChangeSets(w)).map((p) => p.id)).toEqual(['p5']);
    await w.close();
  });
});

it('groups, validates and persists each add, then previews and applies dependencies in order', async () => {
  const { w, person } = await world();
  let saves = 0;
  const writer = changeSetWriter(w, 'chat', () => saves++);
  const entity = { kind: 'entity', typeId: person.id, proposed: '---\nname: Mira\n---\nFirst' } as const;
  const first = await writer.add([entity], '');
  expect(first.refs).toEqual(['e1']);
  expect(await listChangeSets(w)).toEqual([first.set]);
  const entityId = 'ref:e1';
  await expect(writer.add([{ kind: 'rename', entityId: 'ref:e2', name: 'X' }], 'bad')).rejects.toThrow('Invalid');
  await writer.add([
    { kind: 'fields', entityId, set: { Title: [{ value: 'Lady', from: '=1/day' }], exists: { from: '=1/day' } } },
    { kind: 'page', entityId, mode: 'append', markdown: 'Second' },
    { kind: 'rename', entityId, name: 'Lady Mira' },
  ], 'Mira');
  const { set, refs } = await writer.add([entity], 'another');
  expect(refs).toEqual(['e2']);
  expect(set.note).toBe('Mira; another');
  expect(set.ops.map(o => o.id)).toEqual(['op1', 'op2', 'op3', 'op4', 'op5']);
  expect(saves).toBe(3);
  expect(await listChangeSets(w)).toEqual([set]);
  const previews = await previewChangeSet(w, set);
  expect(previews.flatMap(p => p.problems)).toEqual([]);
  expect(previews[2]!.diff).toEqual(expect.arrayContaining([{ op: ' ', text: 'First' }, { op: '+', text: 'Second' }]));
  expect((await previewOp(w, set, set.ops[3]!)).title).toContain('Lady Mira');
  expect(C.listEntries(w.index)).toHaveLength(1);
  const partial = await applyChangeSet(w, set, ['op2', 'op5'], () => true);
  expect(partial[1]).toMatchObject({ status: 'skipped', message: expect.stringContaining('op1') });
  expect(remainingOps(set, partial)).toEqual(set.ops.slice(0, 4));
  const result = await applyChangeSet(w, set, ['op1', 'op2', 'op3'], (_, id) => !id || !!C.getEntry(w.index, id));
  expect(result.slice(0, 3).map(r => r.status)).toEqual(['applied', 'applied', 'applied']);
  const pending = { ...set, ops: remainingOps(set, result) };
  expect(isChangeSet(pending)).toBe(true);
  await applyChangeSet(w, pending, ['op4'], () => true);
  const mira = C.listEntries(w.index).find(e => e.name === 'Lady Mira')!;
  expect(mira.exists?.from).toMatchObject({ day: 1 });
  const doc = await w.entity(mira.id);
  const read = () => C.entityToMarkdown(C.mirrorContext(w.index), doc, true);
  expect(read()).toContain('Lady');
  expect(read()).toContain('First\n\nSecond');
  await applyOp(w, { id: 'a', kind: 'fields', entityId: mira.id, set: { Title: null, exists: null } }, new Map());
  await applyOp(w, { id: 'b', kind: 'page', entityId: mira.id, mode: 'replace', markdown: 'Third' }, new Map());
  expect(read()).not.toMatch(/Title:|exists:|First|Second/);
  expect(read()).toContain('Third');
  expect((await writer.add([entity], 'x'.repeat(2100))).set.note).toHaveLength(2000);
  await dropChangeSet(w, set.id);
  expect(await listChangeSets(w)).toEqual([]);
  await w.close();
});

it('reports failures and skips dependants without undoing earlier changes', async () => {
  const { w, id, person } = await world();
  const ops: Op[] = [
    { id: 'a', kind: 'rename', entityId: id, name: 'New' },
    { id: 'b', kind: 'entity', typeId: person.id, ref: 'e1', proposed: '---\nname: No\nRank: 1\n---' },
    { id: 'c', kind: 'trash', entityId: 'ref:e1' },
    { id: 'd', kind: 'trash', entityId: id },
  ];
  const set = { ...meta, ops };
  const results = await applyChangeSet(w, set, ops.map(o => o.id), op => op.id !== 'd');
  expect(results.map(r => r.status)).toEqual(['applied', 'failed', 'skipped', 'failed']);
  expect(results[2]!.message).toContain('b');
  expect(results[3]!.message).toBe('not allowed');
  expect(remainingOps(set, results)).toEqual(ops.slice(1));
  expect(C.listEntries(w.index).map(e => e.name)).toEqual(['New']);
  await w.close();
});

it('previews trash and restore in sequence and detects stale targets', async () => {
  const { w, id } = await world();
  const trash: Op = { id: 't', kind: 'trash', entityId: id };
  const restore: Op = { ...trash, id: 'r', kind: 'restore' };
  const set = { ...meta, ops: [trash, restore] };
  expect((await previewChangeSet(w, set)).map(p => p.stale)).toEqual([false, false]);
  expect(await w.listTrash()).toEqual([]);
  await applyOp(w, trash, new Map());
  expect((await previewOp(w, set, trash)).stale).toBe(true);
  await applyOp(w, restore, new Map());
  expect((await previewOp(w, { ...meta, ops: [] }, restore)).stale).toBe(true);
  await w.close();
});

it('changes type definitions, retains select options and detects missing fields and types', async () => {
  const { w, person, id } = await world();
  const f = C.addField(w.index, person.id, { kind: 'select', label: 'Rank', options: { many: true, choices: ['A'] } });
  const op: Op = { id: 'a', kind: 'type_change', typeId: person.id, remove: [person.fields[0]!.id],
    choices: [{ fieldId: f.id, choices: ['B'] }], add: [{ label: 'Age', kind: 'number' }] };
  const set = { ...meta, ops: [op] };
  expect((await previewOp(w, set, op)).diff).toContainEqual({ op: '+', text: 'field: Age (number)' });
  await applyOp(w, op, new Map());
  expect(C.getType(w.index, person.id)?.fields[0]?.options).toEqual({ many: true, choices: ['B'] });
  expect((await previewOp(w, set, op)).stale).toBe(true);
  expect((await previewOp(w, set, { ...op, typeId: 'missing' })).stale).toBe(true);
  const bad = await previewOp(w, set, { kind: 'fields', id: 'b', entityId: id, set: { Title: null, exists: 4, Age: 'old' } });
  expect(bad.stale).toBe(true);
  expect(bad.problems).toHaveLength(3);
  await w.close();
});

it('migrates 8a records and rejects invalid sets and malformed operations', async () => {
  const { w, person, id } = await world();
  const old = [
    { kind: 'entity', typeId: person.id, proposed: 'Mira' },
    { kind: 'edit', entityId: id, base: '', proposed: 'New' },
    { kind: 'type', def: person },
  ];
  for (const op of old) await w.putLocal('proposal', op.kind, { ...meta, ...op, id: op.kind });
  const sets = await listChangeSets(w);
  expect(sets.map(s => s.ops[0]?.kind)).toEqual(['entity', 'edit', 'type']);
  expect(sets[0]!.ops[0]).toMatchObject({ ref: 'e1', id: 'op1' });
  const op = sets[0]!.ops[0]!;
  expect(isChangeSet({ ...meta, ops: [op, op] })).toBe(false);
  expect(isChangeSet({ ...meta, ops: [op, { ...op, id: 'other' }] })).toBe(false);
  expect(isChangeSet({ ...meta, ops: [] })).toBe(false);
  expect(isOp({ ...op, proposed: 'x'.repeat(200001) })).toBe(false);
  expect(isOp({ kind: 'fields', id, entityId: id, set: { X: undefined } })).toBe(false);
  expect(isOp({ kind: 'type_change', id, typeId: id, choices: [{}] })).toBe(false);
  await w.close();
});
````

Change `packages/ai/test/prompts.test.ts`:

````diff
--- a/packages/ai/test/prompts.test.ts
+++ b/packages/ai/test/prompts.test.ts
@@ -9,6 +9,9 @@ it('describes the world and the rules of engagement', () => {
   expect(p).toContain('3 Frostmoon 1203');
   expect(p).toContain('Baron Velk');
   expect(p).toContain('propose_');
+  expect(p).toContain('Group related changes');
+  expect(p).toContain('Prefer propose_fields and propose_page');
+  expect(p).toContain('Never claim a change was made');
   expect(worldPrompt({ world: 'Ashfall', canPropose: false })).toContain('cannot propose');
 });
 
````

Delete `packages/ai/test/proposals.test.ts`:

```bash
git rm packages/ai/test/proposals.test.ts
```

Change `packages/ai/test/world-tools.test.ts`:

````diff
--- a/packages/ai/test/world-tools.test.ts
+++ b/packages/ai/test/world-tools.test.ts
@@ -6,7 +6,7 @@ import { afterEach, expect, it } from 'vitest';
 import * as C from '@worldstack/core';
 import { WorldStore } from '@worldstack/storage';
 import { nodePlatform } from '@worldstack/storage/node';
-import type { Proposal } from '../src/proposals.js';
+import { changeSetWriter, listChangeSets } from '../src/changes/sets.js';
 import { worldTools } from '../src/world-tools.js';
 
 const dirs: string[] = [];
@@ -22,15 +22,16 @@ it('reads only visible entities and proposes instead of writing', async () => {
   const velk = C.entityMeta(await world.createEntity(person.id, 'Velk')).id;
   const hidden = C.entityMeta(await world.createEntity(person.id, 'Hidden')).id;
   await world.flush();
-  const saved: Proposal[] = [];
+  const writer = changeSetWriter(world, 'chat');
   const tools = worldTools({
     world,
     visible: (e) => e.id !== hidden,
-    propose: { author: 'chat', save: async (p) => void saved.push(p) },
+    propose: { author: 'chat', writer },
   });
   const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
 
-  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'propose_edit', 'propose_entity', 'propose_type']);
+  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_trash',
+    'propose_edit', 'propose_entity', 'propose_type', 'propose_fields', 'propose_page', 'propose_rename', 'propose_trash', 'propose_restore', 'propose_type_change']);
   expect(JSON.parse(await run('list_entities', {}))).toEqual([{ id: velk, name: 'Velk', type: 'Character' }]);
   expect(JSON.parse(await run('list_types', {}))[0].fields).toEqual([{ label: 'Title', kind: 'text' }]);
   expect(await run('read_entity', { id: velk })).toContain('name: Velk');
@@ -43,9 +44,100 @@ it('reads only visible entities and proposes instead of writing', async () => {
   await expect(run('propose_edit', { entityId: velk, markdown: file.replace('---\n', '---\nrank: 2\n') })).rejects.toThrow('rank: no such field');
   await run('propose_entity', { type: 'character', markdown: '---\nname: Mira\n---\nA smuggler.' });
   await run('propose_type', { name: 'Ship', fields: [{ label: 'Crew', kind: 'number' }] });
-  expect(saved.map((p) => p.kind)).toEqual(['edit', 'entity', 'type']);
+  expect((await listChangeSets(world))[0]!.ops.map((p) => p.kind)).toEqual(['edit', 'entity', 'type']);
   expect(C.listEntries(world.index)).toHaveLength(2);
 
-  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).not.toContain('propose_edit');
+  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks']);
+  await world.close();
+});
+
+async function setup() {
+  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
+  dirs.push(dir);
+  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
+  const person = C.addType(world.index, { name: 'Person', icon: 'user', color: '#000000', fields: [
+    { label: 'Age', kind: 'number' }, { label: 'Rank', kind: 'select', options: { choices: ['A'] } }, { label: 'Friend', kind: 'link' },
+  ] });
+  const entity = C.entityMeta(await world.createEntity(person.id, 'Velk')).id;
+  const hidden = C.entityMeta(await world.createEntity(person.id, 'Hidden')).id;
+  const gone = C.entityMeta(await world.createEntity(person.id, 'Gone')).id;
+  await world.trashEntity(gone);
+  const tools = worldTools({ world, visible: e => e.id !== hidden, propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
+  const run = (name: string, input: unknown) => tools.find(t => t.name === name)!.run(input);
+  return { world, person, entity, hidden, gone, run };
+}
+
+it('reads trash and visible backlinks from fields and pages', async () => {
+  const { world, person, entity, hidden, gone, run } = await setup();
+  const linked = await world.createEntity(person.id, 'Linked');
+  const mention = await world.createEntity(person.id, 'Mention');
+  C.setField(world.index, linked, person.fields[2]!.id, [entity]);
+  for (const doc of [mention, await world.entity(hidden)])
+    C.entityBody(doc).insert(0, C.markdownToBody('[[Velk]]', C.mirrorContext(world.index)));
+  expect(JSON.parse(await run('list_trash', {}))).toEqual([{ id: gone, name: 'Gone', type: 'Person', deletedAt: expect.any(Number) }]);
+  expect(JSON.parse(await run('backlinks', { entity }))).toEqual([
+    { id: C.entityMeta(linked).id, name: 'Linked' }, { id: C.entityMeta(mention).id, name: 'Mention' },
+  ]);
+  await expect(run('backlinks', { entity: hidden })).rejects.toThrow('no entity');
+  await world.close();
+});
+
+it('groups every new tool, resolves draft refs, and keeps changes out of the world', async () => {
+  const { world, person, entity, gone, run } = await setup();
+  expect(await run('propose_entity', { type: 'Person', markdown: '---\nname: Mira\n---' })).toContain('ref:e1');
+  const ref = 'ref:e1';
+  await run('propose_fields', { items: [{ entity: ref, set: { Age: '24', exists: { from: '=1/day' } } }, { entity, set: { Age: null } }], note: 'ages' });
+  await run('propose_page', { items: [{ entity, mode: 'append', markdown: '[[Mira]]' }] });
+  expect(JSON.parse(await run('backlinks', { entity: ref }))).toEqual([{ id: entity, name: 'Velk' }]);
+  expect(JSON.parse(await run('timeline', { entityId: ref }))[0]).toMatchObject({ id: ref, from: '=1/day' });
+  const file = await run('read_entity', { id: ref });
+  expect(file).toContain('Age: 24');
+  await run('propose_edit', { entityId: ref, markdown: file + '\nNew line.' });
+  await run('propose_rename', { items: [{ entity: ref, name: 'Lady Mira' }] });
+  await run('propose_trash', { items: [{ entity }] });
+  await run('propose_restore', { items: [{ entity: gone }] });
+  await run('propose_type_change', { items: [{ type: person.id, remove: ['Age'], add: [{ label: 'Years', kind: 'number' }],
+    choices: [{ field: 'Rank', choices: ['B'] }] }] });
+  const sets = await listChangeSets(world);
+  expect(sets).toHaveLength(1);
+  expect(sets[0]!.ops.map(o => o.kind)).toEqual(['entity', 'fields', 'fields', 'page', 'edit', 'rename', 'trash', 'restore', 'type_change']);
+  expect(sets[0]!.ops.at(-1)).toMatchObject({ remove: [person.fields[0]!.id], choices: [{ fieldId: person.fields[1]!.id, choices: ['B'] }] });
+  expect(C.listEntries(world.index).map(e => e.name)).toEqual(['Velk', 'Hidden']);
+  expect(C.getType(world.index, person.id)).toEqual(person);
+  await world.close();
+});
+
+it('collects errors across items and never saves part of an invalid call', async () => {
+  const { world, entity, hidden, gone, run } = await setup();
+  const batch = (name: string, ...items: unknown[]) => run('propose_' + name, { items });
+  await expect(batch('fields', { entity, set: { Age: 4 } }, { entity, set: { Age: 'old' } }, { entity, set: { Unknown: null } }))
+    .rejects.toThrow(/Item 2.*Age.*Item 3.*Unknown/);
+  await expect(batch('page', { entity, mode: 'insert', markdown: 'text' })).rejects.toThrow('mode');
+  await expect(batch('rename', { entity, name: ' ' })).rejects.toThrow('name');
+  await expect(batch('trash', { entity }, { entity: hidden })).rejects.toThrow('no entity');
+  await expect(batch('restore', { entity: gone }, { entity })).rejects.toThrow('not in the trash');
+  await expect(batch('type_change', { type: 'Person', remove: ['Missing'] })).rejects.toThrow('Missing');
+  await expect(batch('type_change', { type: 'Person', choices: [{ field: 'Age', choices: ['x'] }] })).rejects.toThrow('does not apply');
+  await expect(batch('type_change', { type: 'Person', add: [{ label: 'Bad', kind: 'select' }] })).rejects.toThrow('choice');
+  await expect(batch('trash', { entity: 'ref:e1' })).rejects.toThrow('Unknown reference');
+  await expect(batch('trash')).rejects.toThrow('at least one');
+  await expect(batch('fields', { entity, set: {} })).rejects.toThrow('Invalid');
+  await expect(run('propose_trash', { items: [{ entity }], note: 'x'.repeat(2001) })).rejects.toThrow('too long');
+  await expect(run('propose_entity', { type: 'Person', markdown: 'no name' })).rejects.toThrow('name');
+  await expect(run('propose_type', { name: 'Ship', fields: [{ label: 'Bad', kind: 'other' }] })).rejects.toThrow('Invalid');
+  expect(await listChangeSets(world)).toEqual([]);
+  await world.close();
+});
+
+it('keeps draft ids out of backlinks and type changes', async () => {
+  const { world, run, entity } = await setup();
+  await run('propose_entity', { type: 'Person', markdown: '---\nname: Mira\n---' });
+  await run('propose_entity', { type: 'Person', markdown: '---\nname: Baron\n---\n[[Mira]]' });
+  expect(JSON.parse(await run('backlinks', { entity: 'ref:e1' }))).toEqual([{ id: 'ref:e2', name: 'Baron' }]);
+  await run('propose_type_change', { items: [{ type: 'Person', add: [{ label: 'New', kind: 'text' }] }] });
+  await expect(run('propose_type_change', { items: [{ type: 'Person', remove: ['New'] }] })).rejects.toThrow('still proposed');
+  await expect(run('propose_edit', { entityId: entity, markdown: '---\nname: null\n---' })).rejects.toThrow('valid name');
+  await expect(run('propose_fields', { items: [{ entity, set: { Friend: '[[Missing]]' } }] })).rejects.toThrow('no entity named');
+  expect((await listChangeSets(world))[0]!.ops).toHaveLength(3);
   await world.close();
 });
````

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/changes.test.ts test/prompts.test.ts test/world-tools.test.ts`
Expected: FAIL (the code under test does not exist yet).

- [ ] **Step 3: Implement**

Create `packages/ai/src/changes/engine.ts`:

````ts
import * as Y from 'yjs';
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { lineDiff } from '../diff.js';
import type { Op, OpPreview } from './ops.js';

function clone(doc: Y.Doc) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
type Store = Pick<WorldStore, 'index' | 'createEntity' | 'entity' | 'trashEntity' | 'restoreEntity' | 'listTrash'>;

function resolve(id: string, refs: Map<string, string>) {
  if (!id.startsWith('ref:')) return id;
  const target = refs.get(id.slice(4));
  if (!target) throw new Error(`Unknown reference ${id}`);
  return target;
}

function changeType(index: Y.Doc, op: Extract<Op, { kind: 'type_change' }>) {
  for (const id of op.remove ?? []) C.removeField(index, op.typeId, id);
  for (const { fieldId, choices } of op.choices ?? []) {
    const field = C.getType(index, op.typeId)?.fields.find(f => f.id === fieldId);
    if (!field) throw new Error(`Unknown field: ${fieldId}`);
    C.setFieldOptions(index, op.typeId, fieldId, { ...field.options, choices });
  }
  for (const field of op.add ?? []) C.addField(index, op.typeId, field);
}

export async function execute(store: Store, op: Op, refs: Map<string, string>): Promise<string[]> {
  const { index } = store;
  if (op.kind === 'type') {
    C.addType(index, op.def);
    return [];
  }
  if (op.kind === 'type_change') {
    changeType(clone(index), op); // Validate the entire change before removing any definitions.
    changeType(index, op);
    return [];
  }
  if (op.kind === 'entity') {
    const file = C.parseEntityFile(op.proposed);
    const name = file.front.name;
    if (typeof name !== 'string' || !name.trim()) throw new Error('the file needs a name: line');
    const doc = await store.createEntity(op.typeId, name.trim());
    const problems = C.applyEntityFile(C.mirrorContext(index), doc, undefined, file);
    if (!problems.length) refs.set(op.ref, C.entityMeta(doc).id);
    return problems;
  }
  const id = resolve(op.entityId, refs);
  if (op.kind === 'restore') {
    if (!(await store.listTrash()).some(t => t.id === id)) throw new Error('the entity is not in the trash');
    await store.restoreEntity(id);
    return [];
  }
  const entry = C.getEntry(index, id);
  if (!entry) throw new Error('the entity no longer exists or is in the trash');
  if (op.kind === 'trash') {
    await store.trashEntity(id);
    return [];
  }
  // withEntity can return a throwaway doc. Accepted changes need a tracked doc.
  const doc = await store.entity(id);
  const ctx = C.mirrorContext(index);
  if (op.kind === 'edit') {
    const base = C.parseEntityFile(op.base);
    const theirs = C.parseEntityFile(op.proposed);
    if ('name' in theirs.front && (typeof theirs.front.name !== 'string' || !theirs.front.name.trim()))
      return ['the file needs a valid name: line'];
    const problems = C.applyEntityFile(ctx, doc, base, theirs);
    const name = theirs.front.name;
    if (typeof name === 'string' && name.trim() && name !== base.front.name) C.renameEntity(index, doc, name.trim());
    return problems;
  }
  if (op.kind === 'fields') {
    const keys = C.fieldKeys(C.getType(index, entry.typeId)).pub;
    const problems: string[] = [];
    for (const [label, raw] of Object.entries(op.set)) {
      try {
        if (label === 'exists') {
          const range = raw === null ? null : typeof raw === 'object' && !Array.isArray(raw) ? ctx.parseBound(raw) : undefined;
          if (range === undefined) throw new Error('cannot read these dates');
          C.setExistence(index, doc, range);
        } else {
          const field = keys.get(label);
          if (!field) throw new Error('no such field');
          const parsed = C.parseValue(ctx, field, raw);
          if (!parsed.ok) throw new Error(parsed.error);
          C.setField(index, doc, field.id, parsed.value);
        }
      } catch (e) {
        problems.push(`${label}: ${message(e)}`);
      }
    }
    return problems;
  }
  if (op.kind === 'rename') C.renameEntity(index, doc, op.name);
  else {
    const body = C.entityBody(doc);
    const nodes = C.markdownToBody(op.markdown, ctx);
    doc.transact(() => {
      if (op.mode === 'replace') body.delete(0, body.length);
      body.insert(body.length, nodes);
    });
  }
  return [];
}

const fieldList = (type: C.NewTypeDef) => type.fields.map(f =>
  `field: ${f.label} (${f.kind})${f.options?.choices ? ' ' + f.options.choices.join(', ') : ''}`).join('\n');

/** Replay in order against one copied index and lazy copies of touched documents. */
export async function draft(world: WorldStore) {
  const index = clone(world.index);
  const docs = new Map<string, Y.Doc>();
  const refs = new Map<string, string>();
  const trash = new Map((await world.listTrash()).map(t => [t.id, t]));
  const store: Store = {
    index,
    async entity(id) {
      if (!docs.has(id)) docs.set(id, await world.withEntity(id, clone));
      return docs.get(id)!;
    },
    async createEntity(typeId, name) {
      const { doc, entry } = C.createEntity(index, typeId, name);
      docs.set(entry.id, doc);
      return doc;
    },
    async listTrash() { return [...trash.values()]; },
    async trashEntity(id) {
      const { typeId, name } = C.getEntry(index, id)!;
      trash.set(id, { id, typeId, name, deletedAt: Date.now() });
      C.removeEntity(index, id);
    },
    async restoreEntity(id) {
      const doc = await store.entity(id);
      C.restoreEntry(index, doc);
      trash.delete(id);
      return doc;
    },
  };
  const lookup = (id: string) => resolve(id, refs);
  async function markdown(id: string) {
    const doc = await store.entity(lookup(id));
    const file = C.entityToMarkdown(C.mirrorContext(index), doc, true);
    return id.startsWith('ref:') ? file.replace(`id: ${lookup(id)}`, `id: ${id}`) : file;
  }
  async function preview(op: Op): Promise<OpPreview> {
    let title: string = op.kind;
    try {
      let before = '';
      let after = '';
      let file = '';
      if (op.kind === 'type') {
        title = `New type: ${op.def.name}`;
      } else if (op.kind === 'type_change' || op.kind === 'entity') {
        const type = C.getType(index, op.typeId);
        if (!type) throw new Error('the type no longer exists');
        if (op.kind === 'type_change') {
          title = `Change ${type.name}`;
          before = fieldList(type);
        } else {
          title = `New ${type.name}: ${C.parseEntityFile(op.proposed).front.name}`;
          file = 'ref:' + op.ref;
        }
      } else {
        const id = lookup(op.entityId);
        const entry = C.getEntry(index, id);
        if (op.kind === 'restore') title = `Restore ${trash.get(id)?.name ?? id}`;
        else {
          if (!entry) throw new Error('the entity no longer exists or is in the trash');
          if (op.kind === 'trash') title = `Trash ${entry.name}`;
          else if (op.kind === 'rename') title = `Rename ${entry.name} to ${op.name}`;
          else {
            title = `Edit ${entry.name}${op.kind === 'edit' ? '' : ' ' + op.kind}`;
            file = op.entityId;
            before = await markdown(file);
          }
        }
      }
      const problems = await execute(store, op, refs);
      if (op.kind === 'type') after = [`type: ${op.def.name}`, fieldList(op.def)].filter(Boolean).join('\n');
      else if (op.kind === 'type_change') after = fieldList(C.getType(index, op.typeId)!);
      else if (file) after = problems.length && op.kind === 'entity' ? '' : await markdown(file);
      else after = title;
      return { title, stale: (op.kind === 'edit' && before !== op.base) || problems.some(p => p.includes('no such field')), problems, diff: lineDiff(before, after) };
    } catch (e) {
      return { title, stale: true, problems: [message(e)], diff: [] };
    }
  }
  function publicId(id: string) {
    for (const [ref, target] of refs) if (target === id) return 'ref:' + ref;
    return id;
  }
  return { index, lookup, publicId, markdown, preview, entity: store.entity };
}
````

Create `packages/ai/src/changes/ops.ts`:

````ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import type { DiffLine } from '../diff.js';
import type { ChangeSet } from './sets.js';
import { draft, execute } from './engine.js';

export type Op = { id: string } & (
  | { kind: 'edit'; entityId: string; base: string; proposed: string }
  | { kind: 'entity'; ref: string; typeId: string; proposed: string }
  | { kind: 'type'; def: C.NewTypeDef }
  | { kind: 'fields'; entityId: string; set: Record<string, unknown | null> }
  | { kind: 'page'; entityId: string; mode: 'append' | 'replace'; markdown: string }
  | { kind: 'rename'; entityId: string; name: string }
  | { kind: 'trash'; entityId: string }
  | { kind: 'restore'; entityId: string }
  | { kind: 'type_change'; typeId: string; add?: C.NewFieldDef[]; remove?: string[]; choices?: { fieldId: string; choices: string[] }[] }
);
export type OpPreview = { title: string; stale: boolean; problems: string[]; diff: DiffLine[] };

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200_000): v is string => typeof v === 'string' && v.length <= max;
const key = (v: unknown) => str(v, 100) && !!v.trim();
const strings = (v: unknown) => Array.isArray(v) && v.length <= 1000 && v.every(s => str(s, 1000) && !!s.trim());
function fields(v: unknown) {
  return Array.isArray(v) && v.length <= 1000 && v.every(f =>
    obj(f) && str(f.label, 1000) && !!f.label.trim() && C.FIELD_KINDS.some(k => k === f.kind)
    && (f.gmOnly === undefined || typeof f.gmOnly === 'boolean')
    && (f.options === undefined || (obj(f.options) && Object.entries(f.options).every(([k, value]) =>
      k === 'many' ? typeof value === 'boolean' : (k === 'choices' || k === 'allowedTypes') && strings(value)))));
}
function value(v: unknown, depth = 0): boolean {
  if (depth > 10) return false;
  if (Array.isArray(v)) return v.every(x => value(x, depth + 1));
  if (obj(v)) return Object.entries(v).every(([k, x]) => str(k, 1000) && value(x, depth + 1));
  return v === null || str(v) || typeof v === 'boolean' || Number.isFinite(v);
}

export function isOp(v: unknown): v is Op {
  if (!obj(v) || !key(v.id)) return false;
  if ('entityId' in v && (v.kind === 'type' || v.kind === 'entity' || v.kind === 'type_change')) return false;
  switch (v.kind) {
    case 'edit': return key(v.entityId) && str(v.base) && str(v.proposed);
    case 'entity': return key(v.ref) && key(v.typeId) && str(v.proposed);
    case 'type': return obj(v.def) && str(v.def.name, 1000) && !!v.def.name.trim()
      && str(v.def.icon, 1000) && str(v.def.color, 1000) && fields(v.def.fields);
    case 'fields': return key(v.entityId) && obj(v.set) && Object.keys(v.set).length > 0 && value(v.set);
    case 'page': return key(v.entityId) && (v.mode === 'append' || v.mode === 'replace') && str(v.markdown);
    case 'rename': return key(v.entityId) && str(v.name, 1000) && !!v.name.trim();
    case 'trash': case 'restore': return key(v.entityId);
    case 'type_change': return key(v.typeId) && (v.add === undefined || fields(v.add))
      && (v.remove === undefined || (Array.isArray(v.remove) && v.remove.every(key)))
      && (v.choices === undefined || (Array.isArray(v.choices) && v.choices.every(c => obj(c) && key(c.fieldId) && strings(c.choices))))
      && [v.add, v.remove, v.choices].some(a => Array.isArray(a) && a.length > 0);
    default: return false;
  }
}

export async function previewOp(world: WorldStore, set: ChangeSet, op: Op): Promise<OpPreview> {
  const copy = await draft(world);
  for (const prior of set.ops) {
    if (prior.id === op.id) break;
    await copy.preview(prior);
  }
  return copy.preview(op);
}

export async function applyOp(world: WorldStore, op: Op, refs: Map<string, string>): Promise<string[]> {
  return execute(world, op, refs);
}
````

Create `packages/ai/src/changes/sets.ts`:

````ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';
import { applyOp, isOp, type Op, type OpPreview } from './ops.js';
import { draft } from './engine.js';

export type ChangeSet = { id: string; created: number; author: string; note: string; ops: Op[] };
export type OpResult = { op: string; status: 'applied' | 'skipped' | 'failed'; message: string };

export function isChangeSet(v: unknown): v is ChangeSet {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<ChangeSet>;
  if (typeof s.id !== 'string' || !s.id.trim() || s.id.length > 100 || !Number.isFinite(s.created)
    || typeof s.author !== 'string' || s.author.length > 100 || typeof s.note !== 'string' || s.note.length > 2000
    || !Array.isArray(s.ops) || !s.ops.length) return false;
  const ids = new Set<string>();
  const refs = new Set<string>();
  for (const op of s.ops) {
    if (!isOp(op) || ids.has(op.id)) return false;
    ids.add(op.id);
    if (op.kind === 'entity') {
      if (refs.has(op.ref)) return false;
      refs.add(op.ref);
    }
    if ('entityId' in op && op.entityId.startsWith('ref:') && !refs.has(op.entityId.slice(4))) return false;
  }
  return true;
}

export async function listChangeSets(world: WorldStore): Promise<ChangeSet[]> {
  const sets: ChangeSet[] = [];
  for (const row of await world.listLocal('proposal')) {
    if (isChangeSet(row)) sets.push(row);
    else if (row && typeof row === 'object' && 'kind' in row && !('ops' in row)) {
      const { id, created, author, note, ...old } = row as Record<string, unknown>;
      if (old.kind !== 'entity' && old.kind !== 'type' && old.kind !== 'edit') continue;
      const set = { id, created, author, note, ops: [{ ...old, id: 'op1', ...(old.kind === 'entity' && { ref: 'e1' }) }] };
      if (isChangeSet(set)) sets.push(set);
    }
  }
  return sets;
}
export const saveChangeSet = (world: WorldStore, set: ChangeSet) => world.putLocal('proposal', set.id, set);
export const dropChangeSet = (world: WorldStore, id: string) => world.deleteLocal('proposal', id);

export async function previewChangeSet(world: WorldStore, set: ChangeSet): Promise<OpPreview[]> {
  const copy = await draft(world);
  const previews = [];
  for (const op of set.ops) previews.push(await copy.preview(op));
  return previews;
}

export async function applyChangeSet(world: WorldStore, set: ChangeSet, selected: string[],
  can: (op: Op, entityId?: string) => boolean): Promise<OpResult[]> {
  const results: OpResult[] = [];
  const refs = new Map<string, string>();
  for (const op of set.ops) {
    if (!selected.includes(op.id)) {
      results.push({ op: op.id, status: 'skipped', message: 'not selected' });
      continue;
    }
    let id = 'entityId' in op ? op.entityId : undefined;
    if (id?.startsWith('ref:')) {
      const ref = id.slice(4);
      id = refs.get(ref);
      if (!id) {
        const source = set.ops.find(o => o.kind === 'entity' && o.ref === ref);
        results.push({ op: op.id, status: 'skipped', message: `Depends on ${source?.id ?? ref} (ref:${ref})` });
        continue;
      }
    }
    try {
      if (!can(op, id)) throw new Error('not allowed');
      // Mirror imports can partially succeed. Check the selected subset against the live world first.
      if (op.kind === 'entity' || op.kind === 'fields' || op.kind === 'edit') {
        const preview = await (await draft(world)).preview(op.kind === 'entity' ? op : { ...op, entityId: id! });
        if (preview.problems.length) throw new Error(preview.problems.join('; '));
      }
      const problems = await applyOp(world, op, refs);
      if (problems.length) throw new Error(problems.join('; '));
      results.push({ op: op.id, status: 'applied', message: op.kind === 'entity' ? refs.get(op.ref)! : 'applied' });
    } catch (e) {
      results.push({ op: op.id, status: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

export function remainingOps(set: ChangeSet, results: OpResult[]): Op[] {
  const applied = new Map(results.filter(r => r.status === 'applied').map(r => [r.op, r.message]));
  // A created entity's result carries its permanent id for pending dependants.
  const refs = new Map<string, string>();
  for (const op of set.ops)
    if (op.kind === 'entity' && applied.has(op.id)) refs.set('ref:' + op.ref, applied.get(op.id)!);
  return set.ops.filter(op => !applied.has(op.id)).map(op =>
    'entityId' in op && refs.has(op.entityId) ? { ...op, entityId: refs.get(op.entityId)! } : op);
}

// Distribute Omit over the union so callers can supply each kind's own fields.
type Input<T = Op> = T extends Op ? Omit<T, 'id' | 'ref'> & { ref?: string } : never;

export function changeSetWriter(world: WorldStore, author: string, onSaved?: () => void) {
  let current: ChangeSet | undefined;
  return {
    async add(ops: Input[], note: string): Promise<{ set: ChangeSet; refs: string[] }> {
      const prior = current ?? { id: C.newId(), author, created: Date.now(), note: '', ops: [] };
      const refs: string[] = [];
      let n = prior.ops.filter(op => op.kind === 'entity').length;
      const added = ops.map((op, i) => {
        const id = 'op' + (prior.ops.length + i + 1);
        if (op.kind !== 'entity') return { ...op, id };
        const ref = 'e' + ++n;
        refs.push(ref);
        return { ...op, id, ref };
      });
      const set = { ...prior, ops: [...prior.ops, ...added], note: [prior.note, note.trim()].filter(Boolean).join('; ').slice(0, 2000) };
      if (!added.length || !isChangeSet(set)) throw new Error('Invalid change set or operation too long');
      await saveChangeSet(world, set);
      current = set;
      onSaved?.();
      return { set, refs };
    },
  };
}
````

Change `packages/ai/src/index.ts`:

````diff
--- a/packages/ai/src/index.ts
+++ b/packages/ai/src/index.ts
@@ -5,7 +5,8 @@ export * from './anthropic.js';
 export * from './openai.js';
 export * from './agent.js';
 export * from './diff.js';
-export * from './proposals.js';
+export * from './changes/ops.js';
+export * from './changes/sets.js';
 export * from './args.js';
 export * from './world-tools.js';
 export * from './mcp.js';
````

Change `packages/ai/src/prompts.ts`:

````diff
--- a/packages/ai/src/prompts.ts
+++ b/packages/ai/src/prompts.ts
@@ -17,7 +17,7 @@ export function worldPrompt(i: WorldPromptInput): string {
     'Check suggestions against everything recorded: geography, factions, history, dates and existing characters. Point out contradictions you notice.',
     'Write entity names as [[Name]] so the app can link them.',
     i.canPropose
-      ? 'You cannot change the world directly. To change or add something, call propose_edit, propose_entity or propose_type; the GM reviews each proposal. Propose only what the user asked for.'
+      ? 'You cannot change the world directly. Group related changes in one answer so the GM can review them as one change set. Prefer propose_fields and propose_page to full-file edits with propose_edit. Use propose_entity or propose_type for new entities or types. Never claim a change was made. It is only proposed until the GM accepts it. Propose only what the user asked for.'
       : 'You cannot propose changes in this world; answer and suggest only.',
     'Be specific and surprising. Prefer concrete names, motives, sensory details and consequences tied to this world over generic fantasy. Avoid stock names and clichés.',
     ...(i.extra ?? []),
````

Delete `packages/ai/src/proposals.ts`:

```bash
git rm packages/ai/src/proposals.ts
```

Change `packages/ai/src/world-tools.ts`:

````diff
--- a/packages/ai/src/world-tools.ts
+++ b/packages/ai/src/world-tools.ts
@@ -2,7 +2,9 @@
 import * as C from '@worldstack/core';
 import type { WorldStore } from '@worldstack/storage';
 import { arg, num, schema, str } from './args.js';
-import { isProposal, previewProposal, type Proposal } from './proposals.js';
+import { draft } from './changes/engine.js';
+import { isOp } from './changes/ops.js';
+import type { ChangeSet, changeSetWriter } from './changes/sets.js';
 import type { Tool } from './types.js';
 
 export interface WorldAccess {
@@ -10,9 +12,13 @@ export interface WorldAccess {
   /** Same filter as the navigator: hides entries outside the viewing date for restricted users. */
   visible(entry: C.IndexEntry): boolean;
   /** Present only when the user can edit the world. */
-  propose?: { author: string; save(p: Proposal): Promise<void> };
+  propose?: { author: string; writer: ReturnType<typeof changeSetWriter> };
 }
 
+type Input = Parameters<ReturnType<typeof changeSetWriter>['add']>[0][number];
+const entity = str('Entity id or ref:eN from propose_entity');
+const note = str('One line for the GM');
+const fieldDefs = { type: 'array', items: schema({ label: str('Field label'), kind: str('Field kind'), options: { type: 'object' } }, ['label', 'kind']) };
 const json = (v: unknown) => JSON.stringify(v);
 
 export function worldTools(a: WorldAccess): Tool[] {
@@ -30,16 +36,55 @@ export function worldTools(a: WorldAccess): Tool[] {
     if (!t) throw new Error(`No type "${wanted}". Types: ${C.listTypes(index).map((t) => t.name).join(', ')}`);
     return t;
   };
-  async function propose(p: Proposal): Promise<string> {
-    if (!isProposal(p)) throw new Error('Not proposed: the note (2000 characters) or another part is too long.');
-    const { problems } = await previewProposal(world, p);
+  let current: ChangeSet | undefined;
+  async function pending() {
+    const copy = await draft(world);
+    for (const op of current?.ops ?? []) await copy.preview(op);
+    return copy;
+  }
+  type Draft = Awaited<ReturnType<typeof pending>>;
+  function target(copy: Draft, id: string) {
+    const entry = C.getEntry(copy.index, copy.lookup(id));
+    if (!entry || !a.visible(entry)) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
+    return entry;
+  }
+  async function propose(input: unknown, items: unknown[], build: (item: unknown, copy: Draft) => Input | Promise<Input>) {
+    const why = arg<string>(input, 'note', 'string', true) ?? '';
+    if (why.length > 2000) throw new Error('The note is too long (2000 characters).');
+    if (!items.length) throw new Error('items must have at least one entry');
+    const copy = await pending();
+    const ops: Input[] = [];
+    const problems: string[] = [];
+    let n = current?.ops.filter(op => op.kind === 'entity').length ?? 0;
+    for (const [i, item] of items.entries()) {
+      try {
+        const op = await build(item, copy);
+        const candidate = { ...op, id: 'check', ...(op.kind === 'entity' && { ref: 'e' + ++n }) };
+        if (!isOp(candidate)) throw new Error(`Invalid or oversized ${op.kind} operation`);
+        if ('entityId' in candidate && candidate.kind !== 'restore') target(copy, candidate.entityId);
+        const preview = await copy.preview(candidate);
+        if (preview.problems.length) throw new Error(preview.problems.join('; '));
+        ops.push(op);
+      } catch (e) {
+        problems.push(`Item ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
+      }
+    }
     if (problems.length) throw new Error('Not proposed. Fix these and try again: ' + problems.join('; '));
-    await a.propose!.save(p);
-    return `Proposed. The GM will review it in the Proposals tab (id ${p.id}).`;
+    const { set, refs } = await a.propose!.writer.add(ops, why);
+    current = set;
+    return `Proposed. The GM will review it in the Proposals tab (id ${set.id}).` +
+      (refs.length ? ' Use ' + refs.map(ref => 'ref:' + ref).join(', ') + ' in later calls.' : '');
   }
-  const meta = (input: unknown) => ({
-    id: C.newId(), created: Date.now(), author: a.propose!.author, note: arg<string>(input, 'note', 'string', true) ?? '',
-  });
+
+  function batch(kind: string, description: string, properties: Record<string, unknown>, build: (item: unknown, copy: Draft) => Input): Tool {
+    return {
+      name: 'propose_' + kind,
+      description: `Propose ${description}. The GM reviews these proposals before applying them.`,
+      schema: schema({ items: { type: 'array', items: schema(properties, kind === 'type_change' ? ['type'] : Object.keys(properties)) }, note }, ['items']),
+      async run(input) { return propose(input, arg(input, 'items', 'array'), build); },
+    };
+  }
+  const entityId = (item: unknown) => arg<string>(item, 'entity', 'string');
 
   const tools: Tool[] = [
     {
@@ -62,7 +107,7 @@ export function worldTools(a: WorldAccess): Tool[] {
       async run() {
         return json(C.listTypes(index).map((t) => ({
           id: t.id, name: t.name,
-          fields: t.fields.filter((f) => !f.gmOnly).map((f) => ({ label: f.label, kind: f.kind, ...(Object.keys(f.options).length && { options: f.options }) })),
+          fields: [...C.fieldKeys(t).pub].map(([label, f]) => ({ label, kind: f.kind, ...(Object.keys(f.options).length && { options: f.options }) })),
         })));
       },
     },
@@ -79,9 +124,14 @@ export function worldTools(a: WorldAccess): Tool[] {
     {
       name: 'read_entity',
       description: 'One entity as a Markdown file: YAML frontmatter with its fields (dated values as timelines) and its page text. Links are written [[Name]].',
-      schema: schema({ id: str('Entity id') }, ['id']),
+      schema: schema({ id: entity }, ['id']),
       async run(input) {
         const id = arg<string>(input, 'id', 'string');
+        if (id.startsWith('ref:')) {
+          const copy = await pending();
+          target(copy, id);
+          return copy.markdown(id);
+        }
         visibleEntry(id);
         return markdown(id);
       },
@@ -89,11 +139,13 @@ export function worldTools(a: WorldAccess): Tool[] {
     {
       name: 'timeline',
       description: 'Dated facts. With entityId: that entity\'s lifespan and every dated field value. Without: every entity whose lifespan overlaps the from/to window (events, reigns, lives). Dates use the world calendar, as in entity files.',
-      schema: schema({ entityId: str('Entity id'), from: str('Start date, inclusive'), to: str('End date, exclusive') }),
+      schema: schema({ entityId: entity, from: str('Start date, inclusive'), to: str('End date, exclusive') }),
       async run(input) {
-        const ctx = C.mirrorContext(index);
-        const resolve = C.resolver(index);
         const id = arg<string>(input, 'entityId', 'string', true);
+        const copy = id?.startsWith('ref:') ? await pending() : undefined;
+        const source = copy?.index ?? index;
+        const ctx = C.mirrorContext(source);
+        const resolve = C.resolver(source);
         const from = arg<string>(input, 'from', 'string', true);
         const to = arg<string>(input, 'to', 'string', true);
         const window = from || to ? ctx.parseBound({ ...(from && { from }), ...(to && { to }) }) : {};
@@ -102,52 +154,81 @@ export function worldTools(a: WorldAccess): Tool[] {
         const hi = window.to === undefined ? Infinity : resolve(window.to) ?? Infinity;
         const overlaps = (r: C.Range) => C.startOf(r, resolve) < hi && (r.to === undefined ? Infinity : resolve(r.to) ?? Infinity) > lo;
         const out: Record<string, unknown>[] = [];
-        const entries = id ? [visibleEntry(id)] : C.listEntries(index).filter(a.visible);
+        const entries = id ? [copy ? target(copy, id) : visibleEntry(id)] : C.listEntries(index).filter(a.visible);
         for (const e of entries)
-          if (e.exists && overlaps(e.exists)) out.push({ entity: e.name, id: e.id, type: typeName(e.typeId), what: 'exists', ...ctx.bound(e.exists) });
+          if (e.exists && overlaps(e.exists)) out.push({ entity: e.name, id: id ?? e.id, type: typeName(e.typeId), what: 'exists', ...ctx.bound(e.exists) });
         if (id) {
-          const type = C.getType(index, entries[0]!.typeId);
-          await world.withEntity(id, (doc) => {
-            const values = C.getFieldValues(doc);
-            for (const f of type?.fields ?? []) {
-              const v = values[f.id];
-              if (f.gmOnly || !C.isTimeline(v)) continue;
-              for (const t of v.timeline)
-                if (overlaps(t)) out.push({ field: f.label, value: C.formatValue(ctx, f, t.value), ...ctx.bound(C.rangeOf(t)) });
-            }
-          });
+          const type = C.getType(source, entries[0]!.typeId);
+          const values = copy ? C.getFieldValues(await copy.entity(copy.lookup(id))) : await world.withEntity(id, C.getFieldValues);
+          for (const f of type?.fields ?? []) {
+            const v = values[f.id];
+            if (f.gmOnly || !C.isTimeline(v)) continue;
+            for (const t of v.timeline)
+              if (overlaps(t)) out.push({ field: f.label, value: C.formatValue(ctx, f, t.value), ...ctx.bound(C.rangeOf(t)) });
+          }
         }
         return json(out.slice(0, 300));
       },
     },
+    {
+      name: 'backlinks',
+      description: 'Up to 100 visible entities linking to this entity by mention or field.',
+      schema: schema({ entity }, ['entity']),
+      async run(input) {
+        const id = entityId(input);
+        const copy = id.startsWith('ref:') ? await pending() : undefined;
+        const wanted = copy ? target(copy, id).id : visibleEntry(id).id;
+        const source = copy?.index ?? index;
+        const out = [];
+        for (const e of C.listEntries(source).filter(a.visible)) {
+          const links = copy ? C.extractLinks(source, await copy.entity(e.id)) : await world.withEntity(e.id, doc => C.extractLinks(index, doc));
+          if (links.includes(wanted)) out.push({ id: copy?.publicId(e.id) ?? e.id, name: e.name });
+          if (out.length === 100) break;
+        }
+        return json(out);
+      },
+    },
   ];
   if (!a.propose) return tools;
+  // Trashed names can be spoilers, and only editors can restore.
+  tools.push(
+    {
+      name: 'list_trash',
+      description: 'List trashed entities with their ids, names, types and deletion dates.',
+      schema: schema({}),
+      async run() {
+        return json((await world.listTrash()).map(t => ({ id: t.id, name: t.name, type: typeName(t.typeId), deletedAt: t.deletedAt })));
+      },
+    },
+  );
   tools.push(
     {
       name: 'propose_edit',
       description: 'Propose a change to one entity. Send the COMPLETE revised file in the read_entity format (read it first). Only your differences are proposed; the GM accepts or rejects. You cannot change the world directly.',
-      schema: schema({ entityId: str('Entity id'), markdown: str('The complete revised file'), note: str('One line for the GM: what and why') }, ['entityId', 'markdown']),
+      schema: schema({ entityId: entity, markdown: str('The complete revised file'), note: str('One line for the GM: what and why') }, ['entityId', 'markdown']),
       async run(input) {
         const entityId = arg<string>(input, 'entityId', 'string');
-        visibleEntry(entityId);
-        return propose({ ...meta(input), kind: 'edit', entityId, base: await markdown(entityId), proposed: arg<string>(input, 'markdown', 'string') });
+        return propose(input, [input], async (_, copy) => {
+          target(copy, entityId);
+          const base = entityId.startsWith('ref:') ? await copy.markdown(entityId) : await markdown(entityId);
+          return { kind: 'edit', entityId, base, proposed: arg<string>(input, 'markdown', 'string') };
+        });
       },
     },
     {
       name: 'propose_entity',
-      description: 'Propose a new entity: a Markdown file with a name: line, field labels as keys, and page text after the frontmatter. Call list_types first for the field labels.',
+      description: 'Propose a new entity for GM review. Returns a ref:eN for later calls. Send a Markdown file with a name: line, field labels as keys, and page text after the frontmatter. Call list_types first for the field labels.',
       schema: schema({ type: str('Type id or name'), markdown: str('The new file'), note: str('One line for the GM') }, ['type', 'markdown']),
       async run(input) {
-        return propose({ ...meta(input), kind: 'entity', typeId: findType(arg<string>(input, 'type', 'string')).id, proposed: arg<string>(input, 'markdown', 'string') });
+        return propose(input, [input], () => ({ kind: 'entity', typeId: findType(arg<string>(input, 'type', 'string')).id, proposed: arg<string>(input, 'markdown', 'string') }));
       },
     },
     {
       name: 'propose_type',
-      description: 'Propose a new entity type. Field kinds: text, number, date, boolean, select (options.choices), link, image, list.',
+      description: 'Propose a new entity type for GM review. Field kinds: text, number, date, boolean, select (options.choices), link, image, list.',
       schema: schema({
         name: str('Type name'), icon: str('Icon name, default book'), color: str('Hex colour like #6b7a3a'),
-        fields: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, kind: { type: 'string' }, options: { type: 'object' } }, required: ['label', 'kind'] } },
-        note: str('One line for the GM'),
+        fields: fieldDefs, note,
       }, ['name', 'fields']),
       async run(input) {
         const def: C.NewTypeDef = {
@@ -156,9 +237,42 @@ export function worldTools(a: WorldAccess): Tool[] {
           color: arg<string>(input, 'color', 'string', true) ?? '#6b6b6b',
           fields: arg<C.NewFieldDef[]>(input, 'fields', 'array'),
         };
-        return propose({ ...meta(input), kind: 'type', def });
+        return propose(input, [input], () => ({ kind: 'type', def }));
       },
     },
+    batch('fields', 'field updates by label, including dated values and exists. Use null to clear', { entity, set: { type: 'object' } },
+      item => ({ kind: 'fields', entityId: entityId(item), set: arg(item, 'set', 'object') })),
+    batch('page', 'appending to or replacing page text', { entity, mode: { type: 'string', enum: ['append', 'replace'] }, markdown: str('Page text') },
+      item => {
+        const mode = arg<string>(item, 'mode', 'string');
+        if (mode !== 'append' && mode !== 'replace') throw new Error('mode must be append or replace');
+        return { kind: 'page', entityId: entityId(item), mode, markdown: arg(item, 'markdown', 'string') };
+      }),
+    batch('rename', 'new entity names', { entity, name: str('New name') },
+      item => ({ kind: 'rename', entityId: entityId(item), name: arg(item, 'name', 'string') })),
+    batch('trash', 'moving entities to the trash', { entity }, item => ({ kind: 'trash', entityId: entityId(item) })),
+    batch('restore', 'restoring entities from list_trash', { entity }, item => ({ kind: 'restore', entityId: entityId(item) })),
+    batch('type_change', 'adding fields, removing fields by label or replacing select choices', {
+      type: str('Type name or id'), add: fieldDefs, remove: { type: 'array', items: str('Field label') },
+      choices: { type: 'array', items: schema({ field: str('Field label'), choices: { type: 'array', items: str('Choice') } }, ['field', 'choices']) },
+    }, (item, copy) => {
+      const typeId = findType(arg(item, 'type', 'string')).id;
+      const fields = C.fieldKeys(C.getType(copy.index, typeId)).pub;
+      const fieldId = (label: string) => {
+        const field = fields.get(label);
+        if (!field) throw new Error(`${label}: no such field`);
+        if (!C.getType(index, typeId)?.fields.some(f => f.id === field.id))
+          throw new Error(`${label}: this field is still proposed. Include its options in the original add.`);
+        return field.id;
+      };
+      const add = arg<C.NewFieldDef[]>(item, 'add', 'array', true);
+      const remove = arg<string[]>(item, 'remove', 'array', true);
+      const choices = arg<unknown[]>(item, 'choices', 'array', true);
+      return {
+        kind: 'type_change', typeId, ...(add && { add }), ...(remove && { remove: remove.map(fieldId) }),
+        ...(choices && { choices: choices.map(c => ({ fieldId: fieldId(arg(c, 'field', 'string')), choices: arg<string[]>(c, 'choices', 'array') })) }),
+      };
+    }),
   );
   return tools;
 }
````

- [ ] **Step 4: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 11 files, 54 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add packages/ai/src/changes/engine.ts packages/ai/src/changes/ops.ts packages/ai/src/changes/sets.ts packages/ai/src/index.ts packages/ai/src/prompts.ts packages/ai/src/proposals.ts packages/ai/src/world-tools.ts packages/ai/test/changes.test.ts packages/ai/test/prompts.test.ts packages/ai/test/proposals.test.ts packages/ai/test/world-tools.test.ts
git commit -m "feat(ai): change sets, entity management tools and prompt (plan 8d phase 2)

Written by Codex from the Plan 8d design; reviewed. list_trash is editor-only.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Entities created earlier in a change set count as visible

**Files:**
- Modify: `packages/ai/src/world-tools.ts`
- Modify: `packages/ai/test/world-tools.test.ts`

In the app, `visible` only knows entities that existed when the tools were built. Without this, `propose_rename { entity: 'ref:e1' }` after `propose_entity` in the same answer fails with "There is no entity with id ref:e1".
---

- [ ] **Step 1: Write the tests**

Change `packages/ai/test/world-tools.test.ts`:

````diff
--- a/packages/ai/test/world-tools.test.ts
+++ b/packages/ai/test/world-tools.test.ts
@@ -141,3 +141,19 @@ it('keeps draft ids out of backlinks and type changes', async () => {
   expect((await listChangeSets(world))[0]!.ops).toHaveLength(3);
   await world.close();
 });
+
+it('treats entities created earlier in the same change set as visible', async () => {
+  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
+  dirs.push(dir);
+  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
+  C.addType(world.index, { name: 'Character', icon: 'user', color: '#000000', fields: [] });
+  // Like the UI: only entities that existed when the tools were built pass the filter.
+  const known = new Set(C.listEntries(world.index).map((e) => e.id));
+  const tools = worldTools({ world, visible: (e) => known.has(e.id), propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
+  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
+  expect(await run('propose_entity', { type: 'Character', markdown: '---\nname: Saltmere Warden\n---\n' })).toContain('ref:e1');
+  await run('propose_rename', { items: [{ entity: 'ref:e1', name: 'Saltmere Keeper' }] });
+  expect(await run('read_entity', { id: 'ref:e1' })).toContain('name: Saltmere Keeper');
+  expect((await listChangeSets(world))[0]!.ops.map((op) => op.kind)).toEqual(['entity', 'rename']);
+  await world.close();
+});
````

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/world-tools.test.ts`
Expected: FAIL (the code under test does not exist yet).

- [ ] **Step 3: Implement**

Change `packages/ai/src/world-tools.ts`:

````diff
--- a/packages/ai/src/world-tools.ts
+++ b/packages/ai/src/world-tools.ts
@@ -45,7 +45,8 @@ export function worldTools(a: WorldAccess): Tool[] {
   type Draft = Awaited<ReturnType<typeof pending>>;
   function target(copy: Draft, id: string) {
     const entry = C.getEntry(copy.index, copy.lookup(id));
-    if (!entry || !a.visible(entry)) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
+    // A ref: entity was created earlier in this change set; the visibility filter only knows existing ones.
+    if (!entry || (!id.startsWith('ref:') && !a.visible(entry))) throw new Error(`There is no entity with id ${id}. Use search or list_entities.`);
     return entry;
   }
   async function propose(input: unknown, items: unknown[], build: (item: unknown, copy: Draft) => Input | Promise<Input>) {
````

- [ ] **Step 4: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 11 files, 55 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add packages/ai/src/world-tools.ts packages/ai/test/world-tools.test.ts
git commit -m "fix(ai): entities created earlier in a change set count as visible

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Change sets in the Proposals tab

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`
- Modify: `packages/ui/src/assistant.tsx`
- Modify: `packages/ui/src/style.css`

- `toolsFor` gives each call its own `changeSetWriter`, so one answer gives one set.
- The card shows a summary line, one checkbox per operation with its preview, and **Accept selected**, **Accept all** and **Reject** buttons.
- After accepting, unticked and failed operations stay in the set (`remainingOps`). The set is dropped once nothing is left.

The e2e reads entity ids from the Markdown mirror (`Character/Odo Brask.md`), because the fake model needs real ids.

- [ ] **Step 1: Implement**

Change `packages/ui/src/assistant.tsx`:

````diff
--- a/packages/ui/src/assistant.tsx
+++ b/packages/ui/src/assistant.tsx
@@ -2,9 +2,9 @@
 import { useEffect, useRef, useState } from 'react';
 import * as C from '@worldstack/core';
 import {
-  applyProposal, dropProposal, handleMcp, listProposals, loadSettings, previewProposal, providerChat, runAgent,
-  createRequest, recentGenerated, saveProposal, storeSettings, worldPrompt, worldTools, type Card, type Extension, type Message,
-  type Preview, type Proposal, type ProviderKind, type ProviderStatus, type Tool,
+  applyChangeSet, changeSetWriter, createRequest, dropChangeSet, handleMcp, listChangeSets, loadSettings, previewChangeSet, providerChat,
+  recentGenerated, remainingOps, runAgent, saveChangeSet, storeSettings, worldPrompt, worldTools, type Card, type ChangeSet, type Extension,
+  type Message, type Op, type OpPreview, type OpResult, type ProviderKind, type ProviderStatus, type Tool,
 } from '@worldstack/ai';
 import { Icon } from './icon.js';
 import { ChatMarkdown } from './markdown.js';
@@ -19,15 +19,8 @@ export function toolsFor(ctx: Context, author: string, onProposal?: () => void):
   return worldTools({
     world: ctx.world,
     visible: (e) => ids.has(e.id),
-    ...(ctx.can() && {
-      propose: {
-        author,
-        save: async (p: Proposal) => {
-          await saveProposal(ctx.world, p);
-          onProposal?.();
-        },
-      },
-    }),
+    // One writer per call of toolsFor: everything proposed during one answer lands in one change set.
+    ...(ctx.can() && { propose: { author, writer: changeSetWriter(ctx.world, author, onProposal) } }),
   });
 }
 
@@ -58,8 +51,8 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
     const tool = all.tools.find((t) => t.name === 'get_rule');
     if (tool) run(async () => setSource(await tool.run({ id })));
   };
-  const [proposals, setProposals] = useState<Proposal[]>([]);
-  const refresh = () => run(async () => setProposals(await listProposals(world)));
+  const [proposals, setProposals] = useState<ChangeSet[]>([]);
+  const refresh = () => run(async () => setProposals(await listChangeSets(world)));
   useEffect(() => {
     if (ai) run(async () => setStatus(await ai.status()));
     refresh();
@@ -193,36 +186,79 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
   );
 }
 
-function Proposals({ ctx, proposals, refresh }: { ctx: Context; proposals: Proposal[]; refresh: () => void }) {
+function Proposals({ ctx, proposals, refresh }: { ctx: Context; proposals: ChangeSet[]; refresh: () => void }) {
   if (!proposals.length) return <p>No pending proposals.</p>;
-  return <>{proposals.map((p) => <ProposalCard key={p.id} ctx={ctx} p={p} refresh={refresh} />)}</>;
+  return <>{proposals.map((set) => <ChangeSetCard key={set.id} ctx={ctx} set={set} refresh={refresh} />)}</>;
 }
 
-function ProposalCard({ ctx, p, refresh }: { ctx: Context; p: Proposal; refresh: () => void }) {
-  const [preview, setPreview] = useState<Preview>();
-  useEffect(() => ctx.run(async () => setPreview(await previewProposal(ctx.world, p))), [p, ctx.revision]);
+const NOUNS: Record<Op['kind'], [string, string]> = {
+  edit: ['edit', 'edits'], entity: ['new entity', 'new entities'], type: ['new type', 'new types'], fields: ['field change', 'field changes'],
+  page: ['page change', 'page changes'], rename: ['rename', 'renames'], trash: ['move to trash', 'moves to trash'],
+  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'],
+};
+function summary(ops: Op[]): string {
+  const counts = new Map<Op['kind'], number>();
+  for (const op of ops) counts.set(op.kind, (counts.get(op.kind) ?? 0) + 1);
+  return [...counts].map(([kind, n]) => `${n} ${NOUNS[kind][n === 1 ? 0 : 1]}`).join(', ');
+}
+/** Page and field edits need the entity's permission; anything that changes the index needs world edit rights. */
+function allowed(ctx: Context, op: Op, entityId?: string): boolean {
+  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' ? ctx.can(entityId) : ctx.can();
+}
+
+function ChangeSetCard({ ctx, set, refresh }: { ctx: Context; set: ChangeSet; refresh: () => void }) {
+  const [previews, setPreviews] = useState<OpPreview[]>();
+  const [picked, pick] = useState<Set<string>>(() => new Set(set.ops.map((op) => op.id)));
+  const [done, setDone] = useState<(OpResult & { title: string })[]>([]);
+  useEffect(() => ctx.run(async () => setPreviews(await previewChangeSet(ctx.world, set))), [set, ctx.revision]);
+  const accept = (ids: string[]) => ctx.run(async () => {
+    const titles = new Map(set.ops.map((op, i) => [op.id, previews?.[i]?.title ?? op.kind]));
+    const results = await applyChangeSet(ctx.world, set, ids, (op, id) => allowed(ctx, op, id));
+    setDone(results.filter((r) => ids.includes(r.op)).map((r) => ({ ...r, title: titles.get(r.op)! })));
+    // Unticked and failed operations stay for another look; the set leaves once nothing is left.
+    const rest = remainingOps(set, results);
+    if (rest.length) await saveChangeSet(ctx.world, { ...set, ops: rest });
+    else await dropChangeSet(ctx.world, set.id);
+    pick(new Set());
+    refresh();
+  });
+  const chosen = set.ops.filter((op) => picked.has(op.id)).map((op) => op.id);
   return (
     <article className="proposal">
-      <h3>{preview?.title ?? '…'}</h3>
-      {p.note && <p>{p.note}</p>}
-      <small>From {p.author === 'mcp' ? 'an external assistant (MCP)' : 'the assistant'}</small>
-      {preview?.stale && <p role="alert">Changed since this was proposed. The diff shows the result of merging with the current version.</p>}
-      {preview?.problems.map((x) => <p key={x} role="alert">{x}</p>)}
-      <pre>{preview?.diff.filter((l) => l.op !== ' ').map((l, i) => <span key={i} className={l.op === '+' ? 'add' : 'del'}>{l.op} {l.text}{'\n'}</span>)}</pre>
+      <h3>{summary(set.ops)}</h3>
+      {set.note && <p>{set.note}</p>}
+      <small>From {set.author === 'mcp' ? 'an external assistant (MCP)' : 'the assistant'}</small>
+      {done.length > 0 && (
+        <ul className="results" aria-label="Results">
+          {done.map((r) => <li key={r.op} className={r.status}>{r.title}: {r.status === 'applied' ? 'done' : r.message}</li>)}
+        </ul>
+      )}
+      <ul className="ops">
+        {set.ops.map((op, i) => {
+          const p = previews?.[i];
+          return (
+            <li key={op.id}>
+              <label>
+                <input
+                  type="checkbox"
+                  checked={picked.has(op.id)}
+                  onChange={(e) => pick((was) => { const next = new Set(was); if (e.target.checked) next.add(op.id); else next.delete(op.id); return next; })}
+                />
+                {p?.title ?? '…'}
+              </label>
+              {p?.stale && <p role="alert">Changed since this was proposed. The diff shows the result of merging with the current version.</p>}
+              {p?.problems.map((x) => <p key={x} role="alert">{x}</p>)}
+              {p && p.diff.some((l) => l.op !== ' ') && (
+                <pre>{p.diff.filter((l) => l.op !== ' ').map((l, j) => <span key={j} className={l.op === '+' ? 'add' : 'del'}>{l.op} {l.text}{'\n'}</span>)}</pre>
+              )}
+            </li>
+          );
+        })}
+      </ul>
       <div className="row">
-        <button
-          className="primary"
-          disabled={!ctx.can() || !preview || preview.problems.length > 0}
-          onClick={() => ctx.run(async () => {
-            const problems = await applyProposal(ctx.world, p);
-            await dropProposal(ctx.world, p.id);
-            refresh();
-            if (problems.length) throw new Error('Applied, except: ' + problems.join('; '));
-          })}
-        >
-          Accept
-        </button>
-        <button onClick={() => ctx.run(async () => { await dropProposal(ctx.world, p.id); refresh(); })}>Reject</button>
+        <button className="primary" disabled={!ctx.can() || !previews || !chosen.length} onClick={() => accept(chosen)}>Accept selected</button>
+        <button disabled={!ctx.can() || !previews} onClick={() => accept(set.ops.map((op) => op.id))}>Accept all</button>
+        <button onClick={() => ctx.run(async () => { await dropChangeSet(ctx.world, set.id); refresh(); })}>Reject</button>
       </div>
     </article>
   );
````

Change `packages/ui/src/style.css`:

````diff
--- a/packages/ui/src/style.css
+++ b/packages/ui/src/style.css
@@ -1613,3 +1613,7 @@ dialog[open]::backdrop {
 .assistant .md th { background: var(--surface); }
 .assistant .md .web-link small { opacity: 0.7; overflow-wrap: anywhere; }
 .assistant .md .web-link button { padding: 0 6px; font-size: 11px; }
+.assistant .proposal .ops { list-style: none; margin: 6px 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
+.assistant .proposal .ops label { display: flex; gap: 6px; align-items: baseline; font-weight: 600; }
+.assistant .proposal .results { margin: 6px 0; padding-left: 1.2em; font-size: 13px; }
+.assistant .proposal .results .failed, .assistant .proposal .results .skipped { color: #a3392f; }
````

- [ ] **Step 2: Extend the desktop end-to-end test**

Change `apps/desktop/test/editor.spec.ts`:

````diff
--- a/apps/desktop/test/editor.spec.ts
+++ b/apps/desktop/test/editor.spec.ts
@@ -1,7 +1,7 @@
 import { test, expect } from '@playwright/test';
 import { WorldStore } from '@worldstack/storage';
 import { nodePlatform } from '@worldstack/storage/node';
-import { mkdtemp, rm } from 'node:fs/promises';
+import { mkdtemp, readFile, rm } from 'node:fs/promises';
 import { tmpdir } from 'node:os';
 import { join, resolve, sep } from 'node:path';
 
@@ -479,6 +479,34 @@ test('create, link, date, snapshot and reopen', async ({ page }) => {
     await expect(answer.getByTitle('Copy link')).toBeVisible();
     await answer.locator('td .link', { hasText: 'Aria' }).click();
     await expect(page.getByLabel('Entity title')).toHaveValue('Aria');
+    // Change sets: one answer proposes several changes; the GM ticks which to apply and the rest stay pending.
+    const odoFile = join(dir, 'Character', 'Odo Brask.md');
+    await expect.poll(() => readFile(odoFile, 'utf8').catch(() => '')).toMatch(/^id: /m);
+    const odo = /^id: (\S+)$/m.exec(await readFile(odoFile, 'utf8'))![1]!;
+    const call = (index: number, name: string, args: object) => ({ index, id: 'p' + index, function: { name, arguments: JSON.stringify(args) } });
+    replies = [
+      sse({ choices: [{ delta: { tool_calls: [call(0, 'propose_entity', { type: 'Character', markdown: '---\nname: Saltmere Warden\n---\nKeeps the lighthouse.' })] }, finish_reason: 'tool_calls' }] }),
+      sse({ choices: [{ delta: { tool_calls: [
+        call(0, 'propose_rename', { items: [{ entity: 'ref:e1', name: 'Saltmere Keeper' }] }),
+        call(1, 'propose_trash', { items: [{ entity: odo }], note: 'Odo is no longer needed' }),
+      ] }, finish_reason: 'tool_calls' }] }),
+      sse({ choices: [{ delta: { content: 'Proposed.' }, finish_reason: 'stop' }] }),
+    ];
+    await page.getByLabel('Ask the assistant').fill('Tidy up the harbour');
+    await page.getByLabel('Ask the assistant').press('Enter');
+    await expect(page.locator('.assistant .log')).toContainText('Proposed.');
+    await page.getByRole('button', { name: 'Proposals · 1' }).click();
+    const changes = page.locator('.assistant .proposal');
+    await expect(changes.locator('h3')).toHaveText('1 new entity, 1 rename, 1 move to trash');
+    await changes.getByLabel('Trash Odo Brask').uncheck();
+    await changes.getByText('Accept selected').click();
+    await expect(changes.getByLabel('Results')).toContainText('Rename Saltmere Warden to Saltmere Keeper: done');
+    await expect(page.locator('nav').getByText('Saltmere Keeper', { exact: true })).toBeVisible();
+    await expect(page.locator('nav').getByText('Odo Brask', { exact: true })).toBeVisible();
+    await expect(changes.locator('h3')).toHaveText('1 move to trash');
+    await changes.getByText('Reject').click();
+    await expect(page.locator('.assistant')).toContainText('No pending proposals.');
+    await page.getByRole('button', { name: 'Chat', exact: true }).click();
     await page.getByTitle('Close world').click();
     expect(errors).toEqual([]);
   } finally {
````

- [ ] **Step 3: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 11 files, 55 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: 1 passed, 1 skipped (the native spec needs `NATIVE=1`).

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/test/editor.spec.ts packages/ui/src/assistant.tsx packages/ui/src/style.css
git commit -m "feat(ui): change sets in the Proposals tab (plan 8d phase 2)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Manual check (phase 2)**

With a live model, ask: "Rename the tavern to The Drowned Bell, move the old mayor to the trash, add a Title field to Character, and give the blacksmith the title Master Smith." Confirm one change set with four operations, previews for each, and that accepting a subset leaves the rest pending. Restore the mayor through the assistant ("bring the old mayor back").

- [ ] **Docs and PR (phase 2)**

In `apps/desktop/README.md`, replace the Assistant section's sentence "It cannot change anything: when you ask for changes it sends proposals to the **Proposals** tab, where each shows a diff." with: "It cannot change anything: when you ask for changes, everything it proposes in one answer arrives as one change set in the **Proposals** tab: new entities and types, field and page edits, renames, moves to the trash and restores, and field changes on types. Each operation shows a diff. Tick the ones you want and press **Accept selected**, or **Accept all**; the rest stay pending." In `docs/HANDOFF.md`, add a Plan 8 row note "8d phase 2 (change sets)" and update the `ai` test count to 55. Commit (`docs: change sets (plan 8d phase 2)`), then push and open the PR against `feat/plan-8d-1-formatting`.

---

## Phase 3 — Maps and pins

### Task 6: Map tools and pin proposals

**Files:**
- Modify: `packages/ai/src/changes/engine.ts`
- Modify: `packages/ai/src/changes/ops.ts`
- Modify: `packages/ai/src/changes/sets.ts`
- Create: `packages/ai/src/image-size.ts`
- Modify: `packages/ai/src/index.ts`
- Modify: `packages/ai/src/prompts.ts`
- Modify: `packages/ai/src/world-tools.ts`
- Modify: `packages/ai/test/changes.test.ts`
- Create: `packages/ai/test/image-size.test.ts`
- Modify: `packages/ai/test/prompts.test.ts`
- Modify: `packages/ai/test/world-tools.test.ts`

- The `pins` operation carries `pin` uuids for additions, so the UI can address and drag them.
- `previewOp` returns `map` (the image hash and every pin with its state) for the preview.
- `imageSize` reads the width and height from file headers, so `read_map` can report the image's proportions without decoding it.
---

- [ ] **Step 1: Write the tests**

Change `packages/ai/test/changes.test.ts`:

````diff
--- a/packages/ai/test/changes.test.ts
+++ b/packages/ai/test/changes.test.ts
@@ -8,7 +8,7 @@ import { WorldStore } from '@worldstack/storage';
 import { nodePlatform } from '@worldstack/storage/node';
 import { lineDiff } from '../src/diff.js';
 import { applyOp, isOp, previewOp, type Op } from '../src/changes/ops.js';
-import { applyChangeSet, changeSetWriter, dropChangeSet, isChangeSet, listChangeSets, previewChangeSet, remainingOps, saveChangeSet } from '../src/changes/sets.js';
+import { applyChangeSet, changeSetWriter, dropChangeSet, isChangeSet, listChangeSets, previewChangeSet, remainingOps, saveChangeSet, setPinPosition } from '../src/changes/sets.js';
 
 const dirs: string[] = [];
 afterEach(async () => {
@@ -217,3 +217,90 @@ it('migrates 8a records and rejects invalid sets and malformed operations', asyn
   expect(isOp({ kind: 'type_change', id, typeId: id, choices: [{}] })).toBe(false);
   await w.close();
 });
+
+it('validates pin shapes, bounds, sizes and ref order, and adjusts only proposed coordinates', () => {
+  const pin = C.newId();
+  const add = { pin, entity: 'ref:e1', x: 0, y: 1 };
+  const op: Op = { kind: 'pins', id: 'p', mapId: 'm', add: [add], move: [{ pin: 'm', x: 1, y: 0 }] };
+  const create: Op = { kind: 'entity', id: 'a', ref: 'e1', typeId: 'person', proposed: 'Mira' };
+  const set = { ...meta, ops: [create, op] };
+  expect(isChangeSet(set)).toBe(true);
+  expect(isChangeSet({ ...set, ops: [op, create] })).toBe(false);
+  expect(isOp({ ...op, add: Array(200).fill(add) })).toBe(true);
+  for (const patch of [{ mapId: '' }, { entityId: 'x' }, { add: [], move: [] }, { add: [{}] }, { remove: [''] },
+    { add: [{ ...add, pin: 'bad' }] }, { add: Array(201).fill(add) }, { move: Array(201).fill(add) }, { remove: Array(201).fill(pin) }])
+    expect(isOp({ ...op, ...patch })).toBe(false);
+  for (const x of [-1, 1.01, NaN, Infinity, '0']) {
+    expect(isOp({ ...op, add: [{ ...add, x }] })).toBe(false);
+    expect(isOp({ ...op, move: [{ ...add, y: x }] })).toBe(false);
+  }
+  const dragged = setPinPosition(setPinPosition(set, 'p', pin, 0.12346, -1), 'p', 'm', 3, 0.34567);
+  expect(dragged.ops[1]).toMatchObject({ add: [{ ...add, x: 0.1235, y: 0 }], move: [{ pin: 'm', x: 1, y: 0.3457 }] });
+  expect(op.add![0]!.y).toBe(1);
+  expect(() => setPinPosition(set, 'a', pin, 0, 0)).toThrow('not found');
+  expect(() => setPinPosition(set, 'p', 'absent', 0, 0)).toThrow('not found');
+  expect(() => setPinPosition(set, 'p', pin, NaN, 0)).toThrow('coordinates');
+});
+
+it('previews all pin states and applies one transaction to a tracked map, freeing removed entities', async () => {
+  const { w, person, id } = await world();
+  const doc = await w.createEntity(C.ensureMapType(w.index).id, 'Coast');
+  const mapId = C.entityMeta(doc).id;
+  const map = doc.getMap('map');
+  const hash = 'a'.repeat(64);
+  map.set('base', { kind: 'image', hash });
+  const point = (entityId: string) => ({ type: 'Point', entityId, coordinates: [0, 1] });
+  const keep = C.newId(), move = C.newId(), remove = C.newId(), pin = C.newId();
+  map.set('pin:' + keep, point(C.entityMeta(await w.createEntity(person.id, 'Mira')).id));
+  map.set('pin:' + move, point(C.entityMeta(await w.createEntity(person.id, 'Ashford')).id));
+  map.set('pin:' + remove, point(id));
+  const op: Op = { id: 'p', kind: 'pins', mapId, add: [{ pin, entity: id, x: 0.412, y: 0.233 }],
+    move: [{ pin: move, x: 0.5, y: 0.5 }], remove: [remove] };
+  let writes = 0;
+  map.observe(() => writes++);
+  const preview = await previewOp(w, { ...meta, ops: [op] }, op);
+  expect(preview).toMatchObject({ title: 'Pins on Coast', stale: false, problems: [], map: { mapId, hash } });
+  expect(preview.map?.pins).toEqual(expect.arrayContaining([
+    expect.objectContaining({ pin: keep, state: 'keep', name: 'Mira' }),
+    expect.objectContaining({ pin: move, state: 'move', from: [0, 1], x: 0.5, y: 0.5 }),
+    expect.objectContaining({ pin: remove, state: 'remove' }), expect.objectContaining({ pin, state: 'add' }),
+  ]));
+  expect(preview.diff).toEqual(expect.arrayContaining([{ op: '+', text: 'pin Velk at 0.412, 0.233' },
+    { op: ' ', text: '~ move Ashford to 0.5, 0.5' }, { op: '-', text: 'pin Velk' }]));
+  for (const patch of [{ remove: [] }, { remove: [remove, remove] }, { move: [{ pin: remove, x: 1, y: 0 }] },
+    { remove: ['absent'] }, { move: [{ pin: 'absent', x: 1, y: 0 }] },
+    ...[{ pin: keep }, { entity: 'missing' }, { x: 2 }].map(p => ({ add: [{ ...op.add![0]!, ...p }] }))])
+    expect((await applyOp(w, { ...op, ...patch }, new Map())).length).toBeGreaterThan(0);
+  await expect(applyOp(w, { ...op, mapId: id }, new Map())).rejects.toThrow('Unknown map');
+  expect(writes).toBe(0);
+  expect(await applyOp(w, op, new Map())).toEqual([]);
+  expect(writes).toBe(1);
+  expect(map.has('pin:' + remove)).toBe(false);
+  expect(map.get('pin:' + move)).toMatchObject({ coordinates: [0.5, 0.5] });
+  expect(map.get('pin:' + pin)).toEqual({ ...point(id), coordinates: [0.412, 0.233] });
+  await w.close();
+});
+
+it('resolves pin refs during draft replay, selection and partial acceptance', async () => {
+  const { w, person } = await world();
+  const mapId = C.entityMeta(await w.createEntity(C.ensureMapType(w.index).id, 'Coast')).id;
+  const add = { pin: C.newId(), entity: 'ref:e1', x: 0, y: 1 };
+  const { set } = await changeSetWriter(w, 'chat').add([
+    { kind: 'entity', typeId: person.id, proposed: '---\nname: Mira\n---' },
+    { kind: 'pins', mapId, add: [add] },
+    { kind: 'pins', mapId, add: [{ ...add, pin: C.newId() }] },
+  ], '');
+  const previews = await previewChangeSet(w, set);
+  expect(previews[1]?.map).toMatchObject({ hash: null, pins: [{ name: 'Mira' }] });
+  expect(previews[2]?.problems[0]).toContain('already pinned');
+  expect((await applyChangeSet(w, set, ['op2'], () => true))[1]?.status).toBe('skipped');
+  await w.close();
+  const again = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
+  const results = await applyChangeSet(again, set, ['op1', 'op2'], (op, id) => op.kind !== 'pins' || id === mapId);
+  expect(results[1]?.status).toBe('applied');
+  expect(remainingOps(set, results)).toMatchObject([{ add: [{ entity: results[0]!.message }] }]);
+  await again.close();
+  const last = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
+  expect(C.mapPins(await last.entity(mapId))[0]?.[1].entityId).toBe(results[0]!.message);
+  await last.close();
+});
````

Create `packages/ai/test/image-size.test.ts`:

````ts
import { expect, it } from 'vitest';
import { imageSize } from '../src/image-size.js';

const ascii = (text: string) => [...text].map(c => c.charCodeAt(0));
const webp = ascii('RIFF....WEBP');
const headers: [string, number[], number, number][] = [
  ['PNG', [137, ...ascii('PNG\r\n\x1a\n'), 0, 0, 0, 13, ...ascii('IHDR'), 0, 1, 0, 2, 0, 0, 1, 1], 65538, 257],
  ['GIF87a', [...ascii('GIF87a'), 2, 1, 3, 0], 258, 3],
  ['GIF89a', [...ascii('GIF89a'), 4, 0, 5, 1], 4, 261],
  ['JPEG', [255, 216, 255, 192, 0, 17, 8, 0, 3, 1, 2], 258, 3],
  ['progressive JPEG', [255, 216, 255, 224, 0, 4, 1, 2, 255, 1, 255, 255, 196, 0, 2, 255, 194, 0, 7, 8, 1, 0, 0, 5], 5, 256],
  ['VP8', [...webp, ...ascii('VP8 ....'), 0, 0, 0, 157, 1, 42, 4, 128, 5, 64], 4, 5],
  ['VP8L', [...webp, ...ascii('VP8L....'), 47, 2, 64, 1, 0], 3, 6],
  ['VP8X', [...webp, ...ascii('VP8X........'), 1, 0, 1, 2, 1, 0], 65538, 259],
];
it.each(headers)('reads %s from a byte slice and rejects truncated headers', (_, header, width, height) => {
  const bytes = Uint8Array.from([0, ...header]).subarray(1);
  expect(imageSize(bytes)).toEqual({ width, height });
  for (let i = 0; i < bytes.length; i++) expect(imageSize(bytes.subarray(0, i))).toBeNull();
});
it('rejects garbage, zero dimensions and malformed JPEG segments', () => {
  for (const bytes of [[], [9, 8, 7], [...ascii('GIF89a'), 0, 0, 2, 0], [255, 216, 255, 224, 0, 1], [255, 216, 255, 218]])
    expect(imageSize(Uint8Array.from(bytes))).toBeNull();
});
````

Change `packages/ai/test/prompts.test.ts`:

````diff
--- a/packages/ai/test/prompts.test.ts
+++ b/packages/ai/test/prompts.test.ts
@@ -11,6 +11,7 @@ it('describes the world and the rules of engagement', () => {
   expect(p).toContain('propose_');
   expect(p).toContain('Group related changes');
   expect(p).toContain('Prefer propose_fields and propose_page');
+  expect(p).toMatch(/read_map.*propose_pins.*fractions.*top left.*visible to players/);
   expect(p).toContain('Never claim a change was made');
   expect(worldPrompt({ world: 'Ashfall', canPropose: false })).toContain('cannot propose');
 });
````

Change `packages/ai/test/world-tools.test.ts`:

````diff
--- a/packages/ai/test/world-tools.test.ts
+++ b/packages/ai/test/world-tools.test.ts
@@ -9,6 +9,11 @@ import { nodePlatform } from '@worldstack/storage/node';
 import { changeSetWriter, listChangeSets } from '../src/changes/sets.js';
 import { worldTools } from '../src/world-tools.js';
 
+function textResult(result: unknown) {
+  if (typeof result !== 'string') throw new Error('Expected a text result');
+  return result;
+}
+
 const dirs: string[] = [];
 afterEach(async () => {
   for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
@@ -28,10 +33,10 @@ it('reads only visible entities and proposes instead of writing', async () => {
     visible: (e) => e.id !== hidden,
     propose: { author: 'chat', writer },
   });
-  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
+  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input).then(textResult);
 
-  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_trash',
-    'propose_edit', 'propose_entity', 'propose_type', 'propose_fields', 'propose_page', 'propose_rename', 'propose_trash', 'propose_restore', 'propose_type_change']);
+  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_maps', 'read_map', 'list_trash',
+    'propose_edit', 'propose_entity', 'propose_type', 'propose_fields', 'propose_page', 'propose_rename', 'propose_trash', 'propose_restore', 'propose_type_change', 'propose_pins']);
   expect(JSON.parse(await run('list_entities', {}))).toEqual([{ id: velk, name: 'Velk', type: 'Character' }]);
   expect(JSON.parse(await run('list_types', {}))[0].fields).toEqual([{ label: 'Title', kind: 'text' }]);
   expect(await run('read_entity', { id: velk })).toContain('name: Velk');
@@ -47,7 +52,7 @@ it('reads only visible entities and proposes instead of writing', async () => {
   expect((await listChangeSets(world))[0]!.ops.map((p) => p.kind)).toEqual(['edit', 'entity', 'type']);
   expect(C.listEntries(world.index)).toHaveLength(2);
 
-  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks']);
+  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_maps', 'read_map']);
   await world.close();
 });
 
@@ -63,7 +68,7 @@ async function setup() {
   const gone = C.entityMeta(await world.createEntity(person.id, 'Gone')).id;
   await world.trashEntity(gone);
   const tools = worldTools({ world, visible: e => e.id !== hidden, propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
-  const run = (name: string, input: unknown) => tools.find(t => t.name === name)!.run(input);
+  const run = (name: string, input: unknown) => tools.find(t => t.name === name)!.run(input).then(textResult);
   return { world, person, entity, hidden, gone, run };
 }
 
@@ -150,10 +155,66 @@ it('treats entities created earlier in the same change set as visible', async ()
   // Like the UI: only entities that existed when the tools were built pass the filter.
   const known = new Set(C.listEntries(world.index).map((e) => e.id));
   const tools = worldTools({ world, visible: (e) => known.has(e.id), propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
-  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
+  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input).then(textResult);
   expect(await run('propose_entity', { type: 'Character', markdown: '---\nname: Saltmere Warden\n---\n' })).toContain('ref:e1');
   await run('propose_rename', { items: [{ entity: 'ref:e1', name: 'Saltmere Keeper' }] });
   expect(await run('read_entity', { id: 'ref:e1' })).toContain('name: Saltmere Keeper');
   expect((await listChangeSets(world))[0]!.ops.map((op) => op.kind)).toEqual(['entity', 'rename']);
   await world.close();
 });
+
+it('lists visible maps, filters pins, rounds fractions and tolerates missing or unreadable images', async () => {
+  const { world, entity, hidden, gone, run } = await setup();
+  const doc = await world.createEntity(C.ensureMapType(world.index).id, 'Coast');
+  const id = C.entityMeta(doc).id;
+  const map = doc.getMap('map');
+  const pin = C.newId();
+  for (const entityId of [entity, hidden, gone])
+    map.set('pin:' + (entityId === entity ? pin : C.newId()), { type: 'Point', entityId, coordinates: [0.12349, 0.56789] });
+  const read = async () => JSON.parse(await run('read_map', { map: id }));
+  expect(JSON.parse(await run('list_maps', {}))).toEqual([{ id, name: 'Coast', pins: 1, hasImage: false }]);
+  expect(await read()).toEqual({ id, name: 'Coast', width: null, height: null, pins: [{ pin, entityId: entity, name: 'Velk', x: 0.123, y: 0.568 }] });
+  for (const hash of ['f'.repeat(64), await world.putAsset(Uint8Array.of(1, 2), 'gif')]) {
+    map.set('base', { kind: 'image', hash });
+    expect(await read()).toMatchObject({ width: null, height: null });
+  }
+  const hash = await world.putAsset(Uint8Array.of(71, 73, 70, 56, 57, 97, 3, 0, 4, 0), 'gif');
+  map.set('base', { kind: 'image', hash });
+  expect(await read()).toMatchObject({ width: 3, height: 4 });
+  expect(JSON.parse(await run('list_maps', {}))[0].hasImage).toBe(true);
+  await expect(run('read_map', { map: entity })).rejects.toThrow('Expected a map');
+  await expect(run('read_map', {})).rejects.toThrow('map must be');
+  const restricted = worldTools({ world, visible: e => e.id !== id, propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
+  const call = (name: string) => restricted.find(t => t.name === name)!.run({ map: id });
+  expect(await call('list_maps')).toBe('[]');
+  for (const name of ['read_map', 'propose_pins']) await expect(call(name)).rejects.toThrow('no entity');
+  await world.close();
+});
+
+it('proposes one complete pin op, reports item errors and catches duplicates across calls', async () => {
+  const { world, entity, hidden, run } = await setup();
+  const doc = await world.createEntity(C.ensureMapType(world.index).id, 'Coast');
+  const map = C.entityMeta(doc).id;
+  const pin = C.newId();
+  doc.getMap('map').set('pin:' + pin, { type: 'Point', entityId: entity, coordinates: [0, 1] });
+  const propose = (args: object) => run('propose_pins', { map, ...args });
+  const point = { entity, x: 0.2, y: 0.4 };
+  await expect(propose({})).rejects.toThrow('Invalid');
+  await expect(propose({ map: entity, remove: [pin] })).rejects.toThrow('Expected a map');
+  await expect(propose({ add: Array(201).fill(point) })).rejects.toThrow('200');
+  await expect(propose({ add: [{ ...point, entity: hidden }, { ...point, x: -1 }, { ...point, entity: 'ref:e1' }],
+    move: [{ pin, x: Infinity, y: 0 }], remove: [null, 'missing'] })).rejects.toThrow(/add 1.*no entity.*add 2.*between.*add 3.*Unknown reference.*move 1.*remove 1.*remove 2.*Unknown pin/);
+  await expect(propose({ remove: [pin], add: [point, point] })).rejects.toThrow('add 2: Entity already pinned');
+  expect(await listChangeSets(world)).toEqual([]);
+  await run('propose_entity', { type: 'Person', markdown: '---\nname: Mira\n---' });
+  const ref = { ...point, entity: 'ref:e1' };
+  expect(await propose({ add: [ref], move: [{ pin, x: 1, y: 0 }], note: 'Mark Mira' })).toContain('Proposed');
+  await expect(propose({ add: [ref] })).rejects.toThrow('already pinned');
+  await propose({ remove: [pin], add: [point] });
+  const [set] = await listChangeSets(world);
+  expect(set?.note).toBe('Mark Mira');
+  expect(set?.ops).toMatchObject([{ kind: 'entity' }, { kind: 'pins', mapId: map, add: [{ ...ref, pin: expect.stringMatching(/^[a-f0-9-]{36}$/) }],
+    move: [{ pin, x: 1, y: 0 }] }, { remove: [pin], add: [point] }]);
+  expect(C.mapPins(doc)).toEqual([['pin:' + pin, { type: 'Point', entityId: entity, coordinates: [0, 1] }]]);
+  await world.close();
+});
````

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/changes.test.ts test/image-size.test.ts test/prompts.test.ts test/world-tools.test.ts`
Expected: FAIL (the code under test does not exist yet).

- [ ] **Step 3: Implement**

Change `packages/ai/src/changes/engine.ts`:

````diff
--- a/packages/ai/src/changes/engine.ts
+++ b/packages/ai/src/changes/engine.ts
@@ -29,6 +29,81 @@ function changeType(index: Y.Doc, op: Extract<Op, { kind: 'type_change' }>) {
   for (const field of op.add ?? []) C.addField(index, op.typeId, field);
 }
 
+type PinRows = Partial<Record<'add' | 'move' | 'remove', number[]>>;
+
+async function changePins(store: Store, op: Extract<Op, { kind: 'pins' }>, refs: Map<string, string>,
+  rows?: PinRows): Promise<OpPreview> {
+  const { index } = store;
+  const { mapId } = op;
+  const entry = C.getEntry(index, mapId);
+  if (entry?.typeId !== C.MAP_TYPE) throw new Error('Unknown map');
+  const doc = await store.entity(mapId);
+  const map = doc.getMap('map');
+  const base = map.get('base');
+  const existing = new Map(C.mapPins(doc).map(([key, p]) => [key.slice(4), p]));
+  const changes = new Map<string, C.MapPin | null>();
+  const problems: string[] = [];
+  function check<T>(label: keyof PinRows, items: T[] = [], validate: (item: T) => void) {
+    for (const [i, item] of items.entries()) {
+      try { validate(item); }
+      catch (e) { problems.push(`${label} ${rows?.[label]?.[i] ?? i + 1}: ${message(e)}`); }
+    }
+  }
+  function current(pin: string) {
+    const p = existing.get(pin);
+    if (!p) throw new Error(`Unknown pin ${pin}`);
+    if (changes.has(pin)) throw new Error(`Repeated pin ${pin}`);
+    return p;
+  }
+  check('remove', op.remove, pin => {
+    current(pin);
+    changes.set(pin, null);
+  });
+  const pinned = new Set<string>();
+  for (const [pin, p] of existing) {
+    if (changes.has(pin)) continue;
+    if (pinned.has(p.entityId)) problems.push('Entity pinned twice on this map');
+    pinned.add(p.entityId);
+  }
+  function place(pin: string, entityId: string, x: number, y: number) {
+    if (!C.getEntry(index, entityId)) throw new Error('Unknown entity');
+    const p: C.MapPin = { type: 'Point', coordinates: [x, y], entityId };
+    if (!C.isMapPin(p)) throw new Error('Invalid pin coordinates');
+    changes.set(pin, p);
+  }
+  check('move', op.move, ({ pin, x, y }) => place(pin, current(pin).entityId, x, y));
+  check('add', op.add, ({ pin, entity, x, y }) => {
+    if (!/^[a-f0-9-]{36}$/.test(pin) || map.has('pin:' + pin) || changes.has(pin)) throw new Error('Invalid or duplicate pin id');
+    const id = resolve(entity, refs);
+    if (pinned.has(id)) throw new Error('Entity already pinned on this map');
+    place(pin, id, x, y);
+    pinned.add(id);
+  });
+  const title = `Pins on ${entry.name}`;
+  if (problems.length) return { title, stale: true, problems, diff: [] };
+
+  doc.transact(() => {
+    for (const [pin, value] of changes) {
+      if (value) map.set('pin:' + pin, value);
+      else map.delete('pin:' + pin);
+    }
+  });
+  const pins: NonNullable<OpPreview['map']>['pins'] = [];
+  const diff: OpPreview['diff'] = [];
+  for (const pin of new Set([...existing.keys(), ...changes.keys()])) {
+    const old = existing.get(pin);
+    const change = changes.get(pin);
+    const { entityId, coordinates: [x, y] } = change ?? old!;
+    const name = C.getEntry(index, entityId)?.name ?? entityId;
+    const state = change === null ? 'remove' : !change ? 'keep' : old ? 'move' : 'add';
+    pins.push({ pin, name, x, y, state, ...(state === 'move' && { from: old!.coordinates }) });
+    if (state === 'add') diff.push({ op: '+', text: `pin ${name} at ${x}, ${y}` });
+    if (state === 'move') diff.push({ op: ' ', text: `~ move ${name} to ${x}, ${y}` });
+    if (state === 'remove') diff.push({ op: '-', text: `pin ${name}` });
+  }
+  return { title, stale: false, problems, diff, map: { mapId, hash: C.isMapBase(base) ? base.hash : null, pins } };
+}
+
 export async function execute(store: Store, op: Op, refs: Map<string, string>): Promise<string[]> {
   const { index } = store;
   if (op.kind === 'type') {
@@ -49,6 +124,7 @@ export async function execute(store: Store, op: Op, refs: Map<string, string>):
     if (!problems.length) refs.set(op.ref, C.entityMeta(doc).id);
     return problems;
   }
+  if (op.kind === 'pins') return (await changePins(store, op, refs)).problems;
   const id = resolve(op.entityId, refs);
   if (op.kind === 'restore') {
     if (!(await store.listTrash()).some(t => t.id === id)) throw new Error('the entity is not in the trash');
@@ -147,9 +223,10 @@ export async function draft(world: WorldStore) {
     const file = C.entityToMarkdown(C.mirrorContext(index), doc, true);
     return id.startsWith('ref:') ? file.replace(`id: ${lookup(id)}`, `id: ${id}`) : file;
   }
-  async function preview(op: Op): Promise<OpPreview> {
+  async function preview(op: Op, rows?: PinRows): Promise<OpPreview> {
     let title: string = op.kind;
     try {
+      if (op.kind === 'pins') return await changePins(store, op, refs, rows);
       let before = '';
       let after = '';
       let file = '';
````

Change `packages/ai/src/changes/ops.ts`:

````diff
--- a/packages/ai/src/changes/ops.ts
+++ b/packages/ai/src/changes/ops.ts
@@ -11,16 +11,24 @@ export type Op = { id: string } & (
   | { kind: 'fields'; entityId: string; set: Record<string, unknown | null> }
   | { kind: 'page'; entityId: string; mode: 'append' | 'replace'; markdown: string }
   | { kind: 'rename'; entityId: string; name: string }
+  | { kind: 'pins'; mapId: string; add?: { pin: string; entity: string; x: number; y: number }[];
+      move?: { pin: string; x: number; y: number }[]; remove?: string[] }
   | { kind: 'trash'; entityId: string }
   | { kind: 'restore'; entityId: string }
   | { kind: 'type_change'; typeId: string; add?: C.NewFieldDef[]; remove?: string[]; choices?: { fieldId: string; choices: string[] }[] }
 );
-export type OpPreview = { title: string; stale: boolean; problems: string[]; diff: DiffLine[] };
+export type OpPreview = { title: string; stale: boolean; problems: string[]; diff: DiffLine[];
+  map?: { mapId: string; hash: string | null; pins: {
+    pin: string; name: string; x: number; y: number; state: 'keep' | 'add' | 'move' | 'remove'; from?: [number, number];
+  }[] };
+};
 
 const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
 const str = (v: unknown, max = 200_000): v is string => typeof v === 'string' && v.length <= max;
 const key = (v: unknown) => str(v, 100) && !!v.trim();
 const strings = (v: unknown) => Array.isArray(v) && v.length <= 1000 && v.every(s => str(s, 1000) && !!s.trim());
+const fraction = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
+const position = (v: unknown) => obj(v) && key(v.pin) && fraction(v.x) && fraction(v.y);
 function fields(v: unknown) {
   return Array.isArray(v) && v.length <= 1000 && v.every(f =>
     obj(f) && str(f.label, 1000) && !!f.label.trim() && C.FIELD_KINDS.some(k => k === f.kind)
@@ -37,7 +45,7 @@ function value(v: unknown, depth = 0): boolean {
 
 export function isOp(v: unknown): v is Op {
   if (!obj(v) || !key(v.id)) return false;
-  if ('entityId' in v && (v.kind === 'type' || v.kind === 'entity' || v.kind === 'type_change')) return false;
+  if ('entityId' in v && (v.kind === 'type' || v.kind === 'entity' || v.kind === 'type_change' || v.kind === 'pins')) return false;
   switch (v.kind) {
     case 'edit': return key(v.entityId) && str(v.base) && str(v.proposed);
     case 'entity': return key(v.ref) && key(v.typeId) && str(v.proposed);
@@ -46,6 +54,12 @@ export function isOp(v: unknown): v is Op {
     case 'fields': return key(v.entityId) && obj(v.set) && Object.keys(v.set).length > 0 && value(v.set);
     case 'page': return key(v.entityId) && (v.mode === 'append' || v.mode === 'replace') && str(v.markdown);
     case 'rename': return key(v.entityId) && str(v.name, 1000) && !!v.name.trim();
+    case 'pins': return key(v.mapId)
+      && (v.add === undefined || (Array.isArray(v.add) && v.add.length <= 200 && v.add.every(p =>
+        obj(p) && position(p) && key(p.entity) && typeof p.pin === 'string' && /^[a-f0-9-]{36}$/.test(p.pin))))
+      && (v.move === undefined || (Array.isArray(v.move) && v.move.length <= 200 && v.move.every(position)))
+      && (v.remove === undefined || (Array.isArray(v.remove) && v.remove.length <= 200 && v.remove.every(key)))
+      && [v.add, v.move, v.remove].some(a => Array.isArray(a) && a.length > 0);
     case 'trash': case 'restore': return key(v.entityId);
     case 'type_change': return key(v.typeId) && (v.add === undefined || fields(v.add))
       && (v.remove === undefined || (Array.isArray(v.remove) && v.remove.every(key)))
````

Change `packages/ai/src/changes/sets.ts`:

````diff
--- a/packages/ai/src/changes/sets.ts
+++ b/packages/ai/src/changes/sets.ts
@@ -21,6 +21,7 @@ export function isChangeSet(v: unknown): v is ChangeSet {
       if (refs.has(op.ref)) return false;
       refs.add(op.ref);
     }
+    if (op.kind === 'pins' && op.add?.some(p => p.entity.startsWith('ref:') && !refs.has(p.entity.slice(4)))) return false;
     if ('entityId' in op && op.entityId.startsWith('ref:') && !refs.has(op.entityId.slice(4))) return false;
   }
   return true;
@@ -58,16 +59,16 @@ export async function applyChangeSet(world: WorldStore, set: ChangeSet, selected
       results.push({ op: op.id, status: 'skipped', message: 'not selected' });
       continue;
     }
-    let id = 'entityId' in op ? op.entityId : undefined;
-    if (id?.startsWith('ref:')) {
-      const ref = id.slice(4);
-      id = refs.get(ref);
-      if (!id) {
-        const source = set.ops.find(o => o.kind === 'entity' && o.ref === ref);
-        results.push({ op: op.id, status: 'skipped', message: `Depends on ${source?.id ?? ref} (ref:${ref})` });
-        continue;
-      }
+    const targets = op.kind === 'pins' ? op.add?.map(p => p.entity) ?? [] : 'entityId' in op ? [op.entityId] : [];
+    const missing = targets.find(t => t.startsWith('ref:') && !refs.has(t.slice(4)));
+    if (missing) {
+      const ref = missing.slice(4);
+      const source = set.ops.find(o => o.kind === 'entity' && o.ref === ref);
+      results.push({ op: op.id, status: 'skipped', message: `Depends on ${source?.id ?? ref} (${missing})` });
+      continue;
     }
+    let id = op.kind === 'pins' ? op.mapId : targets[0];
+    if (op.kind !== 'pins' && id?.startsWith('ref:')) id = refs.get(id.slice(4));
     try {
       if (!can(op, id)) throw new Error('not allowed');
       // Mirror imports can partially succeed. Check the selected subset against the live world first.
@@ -92,9 +93,22 @@ export function remainingOps(set: ChangeSet, results: OpResult[]): Op[] {
   for (const op of set.ops)
     if (op.kind === 'entity' && applied.has(op.id)) refs.set('ref:' + op.ref, applied.get(op.id)!);
   return set.ops.filter(op => !applied.has(op.id)).map(op =>
+    op.kind === 'pins' && op.add ? { ...op, add: op.add.map(p => ({ ...p, entity: refs.get(p.entity) ?? p.entity })) } :
     'entityId' in op && refs.has(op.entityId) ? { ...op, entityId: refs.get(op.entityId)! } : op);
 }
 
+export function setPinPosition(set: ChangeSet, opId: string, pin: string, x: number, y: number): ChangeSet {
+  const op = set.ops.find(o => o.id === opId);
+  if (op?.kind !== 'pins') throw new Error('Proposed pin not found');
+  const clamp = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
+  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid pin coordinates');
+  const update = <T extends { pin: string }>(p: T) => p.pin === pin ? { ...p, x: clamp(x), y: clamp(y) } : p;
+  const next = op.add?.some(p => p.pin === pin) ? { ...op, add: op.add.map(update) }
+    : op.move?.some(p => p.pin === pin) ? { ...op, move: op.move.map(update) } : undefined;
+  if (!next) throw new Error('Proposed pin not found');
+  return { ...set, ops: set.ops.map(o => o === op ? next : o) };
+}
+
 // Distribute Omit over the union so callers can supply each kind's own fields.
 type Input<T = Op> = T extends Op ? Omit<T, 'id' | 'ref'> & { ref?: string } : never;
 
````

Create `packages/ai/src/image-size.ts`:

````ts
/** Read dimensions without decoding pixels or requiring a browser. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const has = (at: number, text: string) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
  const size = (width: number, height: number) => width && height ? { width, height } : null;
  const n = bytes.length;
  if (n >= 24 && has(0, '\x89PNG\r\n\x1a\n') && has(12, 'IHDR'))
    return size(data.getUint32(16), data.getUint32(20));
  if (n >= 10 && (has(0, 'GIF87a') || has(0, 'GIF89a')))
    return size(data.getUint16(6, true), data.getUint16(8, true));
  if (has(0, 'RIFF') && has(8, 'WEBP')) {
    if (n >= 30 && has(12, 'VP8 ') && has(23, '\x9d\x01\x2a'))
      return size(data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff);
    if (n >= 25 && has(12, 'VP8L') && bytes[20] === 0x2f) {
      const bits = data.getUint32(21, true);
      return size(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    }
    if (n >= 30 && has(12, 'VP8X')) {
      const u24 = (i: number) => data.getUint16(i, true) + bytes[i + 2]! * 65536;
      return size(1 + u24(24), 1 + u24(27));
    }
  }
  if (has(0, '\xff\xd8')) {
    let i = 2;
    while (bytes[i] === 0xff) {
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (!marker || marker === 0xda || marker === 0xd9) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (i + 2 > n) break;
      const length = data.getUint16(i);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return length >= 7 && i + 7 <= n ? size(data.getUint16(i + 5), data.getUint16(i + 3)) : null;
      i += length;
    }
  }
  return null;
}
````

Change `packages/ai/src/index.ts`:

````diff
--- a/packages/ai/src/index.ts
+++ b/packages/ai/src/index.ts
@@ -26,3 +26,4 @@ export * from './table/history.js';
 export * from './table/party.js';
 export * from './table/tools.js';
 export * from './markdown.js';
+export * from './image-size.js';
````

Change `packages/ai/src/prompts.ts`:

````diff
--- a/packages/ai/src/prompts.ts
+++ b/packages/ai/src/prompts.ts
@@ -19,6 +19,7 @@ export function worldPrompt(i: WorldPromptInput): string {
     i.canPropose
       ? 'You cannot change the world directly. Group related changes in one answer so the GM can review them as one change set. Prefer propose_fields and propose_page to full-file edits with propose_edit. Use propose_entity or propose_type for new entities or types. Never claim a change was made. It is only proposed until the GM accepts it. Propose only what the user asked for.'
       : 'You cannot propose changes in this world; answer and suggest only.',
+    i.canPropose ? 'Use read_map before proposing pins with propose_pins. Measure x and y as fractions of image width and height from the top left, and remember that pins are visible to players in a synced world.' : '',
     'Be specific and surprising. Prefer concrete names, motives, sensory details and consequences tied to this world over generic fantasy. Avoid stock names and clichés.',
     ...(i.extra ?? []),
     // Volatile lines last, so the stable part of the prompt can be cached.
````

Change `packages/ai/src/world-tools.ts`:

````diff
--- a/packages/ai/src/world-tools.ts
+++ b/packages/ai/src/world-tools.ts
@@ -2,6 +2,7 @@
 import * as C from '@worldstack/core';
 import type { WorldStore } from '@worldstack/storage';
 import { arg, num, schema, str } from './args.js';
+import { imageSize } from './image-size.js';
 import { draft } from './changes/engine.js';
 import { isOp } from './changes/ops.js';
 import type { ChangeSet, changeSetWriter } from './changes/sets.js';
@@ -87,6 +88,25 @@ export function worldTools(a: WorldAccess): Tool[] {
   }
   const entityId = (item: unknown) => arg<string>(item, 'entity', 'string');
 
+  const map = str('Map id from list_maps');
+  const pin = str('Pin id from read_map');
+  const xy = { x: num('Fraction of image width'), y: num('Fraction of image height') };
+  function visibleMap(input: unknown) {
+    const entry = visibleEntry(arg(input, 'map', 'string'));
+    if (entry.typeId !== C.MAP_TYPE) throw new Error('Expected a map id from list_maps');
+    return entry;
+  }
+  function mapData(id: string) {
+    return world.withEntity(id, doc => {
+      const base = doc.getMap('map').get('base');
+      const pins = C.mapPins(doc).flatMap(([key, { entityId, coordinates: [x, y] }]) => {
+        const e = C.getEntry(index, entityId);
+        return e && a.visible(e) ? [{ pin: key.slice(4), entityId, name: e.name, x: +x.toFixed(3), y: +y.toFixed(3) }] : [];
+      });
+      return { hash: C.isMapBase(base) ? base.hash : null, pins };
+    });
+  }
+
   const tools: Tool[] = [
     {
       name: 'search',
@@ -189,6 +209,34 @@ export function worldTools(a: WorldAccess): Tool[] {
         return json(out);
       },
     },
+    {
+      name: 'list_maps',
+      description: 'Visible maps with pin counts and whether they have a base image.',
+      schema: schema({}),
+      async run() {
+        const maps = [];
+        for (const { id, name } of C.listEntries(index, C.MAP_TYPE).filter(a.visible)) {
+          const { pins, hash } = await mapData(id);
+          maps.push({ id, name, pins: pins.length, hasImage: !!hash });
+        }
+        return json(maps);
+      },
+    },
+    {
+      name: 'read_map',
+      description: 'Read image dimensions in pixels and visible pins with fractional coordinates from the top left.',
+      schema: schema({ map }, ['map']),
+      async run(input) {
+        const { id, name } = visibleMap(input);
+        const { hash, pins } = await mapData(id);
+        let size = null;
+        if (hash) {
+          try { size = imageSize(await world.readAsset(hash)); }
+          catch { /* The image may not have synced yet. */ }
+        }
+        return json({ id, name, width: size?.width ?? null, height: size?.height ?? null, pins });
+      },
+    },
   ];
   if (!a.propose) return tools;
   // Trashed names can be spoilers, and only editors can restore.
@@ -274,6 +322,56 @@ export function worldTools(a: WorldAccess): Tool[] {
         ...(choices && { choices: choices.map(c => ({ fieldId: fieldId(arg(c, 'field', 'string')), choices: arg<string[]>(c, 'choices', 'array') })) }),
       };
     }),
+    {
+      name: 'propose_pins',
+      description: 'Propose map pins for GM review. Read the map first. Coordinates are fractions from the top left.',
+      schema: schema({
+        map, add: { type: 'array', items: schema({ entity, ...xy }, ['entity', 'x', 'y']) },
+        move: { type: 'array', items: schema({ pin, ...xy }, ['pin', 'x', 'y']) },
+        remove: { type: 'array', items: pin }, note,
+      }, ['map']),
+      async run(input) {
+        return propose(input, [input], async (_, copy) => {
+          const mapId = visibleMap(input).id;
+          const problems: string[] = [];
+          // Keep the original item numbers when malformed rows are omitted from draft validation.
+          const rows: Record<'add' | 'move' | 'remove', number[]> = { add: [], move: [], remove: [] };
+          function list<T>(key: keyof typeof rows, parse: (item: unknown) => T) {
+            const items = arg<unknown[]>(input, key, 'array', true) ?? [];
+            if (items.length > 200) throw new Error(`${key} allows at most 200 entries`);
+            return items.flatMap((item, i): T[] => {
+              try {
+                const parsed = parse(item);
+                rows[key].push(i + 1);
+                return [parsed];
+              } catch (e) {
+                problems.push(`${key} ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
+                return [];
+              }
+            });
+          }
+          function position(item: unknown) {
+            const x = arg<number>(item, 'x', 'number');
+            const y = arg<number>(item, 'y', 'number');
+            if (x < 0 || x > 1 || y < 0 || y > 1) throw new Error('Coordinates must be between 0 and 1');
+            return { x, y };
+          }
+          const add = list('add', item => {
+            const entity = entityId(item);
+            target(copy, entity);
+            return { pin: C.newId(), entity, ...position(item) };
+          });
+          const move = list('move', item => ({ pin: arg<string>(item, 'pin', 'string'), ...position(item) }));
+          const remove = list('remove', pin => arg<string>({ pin }, 'pin', 'string'));
+          const op = { kind: 'pins' as const, mapId, ...(add.length && { add }), ...(move.length && { move }), ...(remove.length && { remove }) };
+          if (problems.length) {
+            const preview = await copy.preview({ ...op, id: 'check' }, rows);
+            throw new Error([...problems, ...preview.problems].join('; '));
+          }
+          return op;
+        });
+      },
+    },
   );
   return tools;
 }
````

- [ ] **Step 4: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 12 files, 69 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add packages/ai/src/changes/engine.ts packages/ai/src/changes/ops.ts packages/ai/src/changes/sets.ts packages/ai/src/image-size.ts packages/ai/src/index.ts packages/ai/src/prompts.ts packages/ai/src/world-tools.ts packages/ai/test/changes.test.ts packages/ai/test/image-size.test.ts packages/ai/test/prompts.test.ts packages/ai/test/world-tools.test.ts
git commit -m "feat(ai): map tools and pin proposals (plan 8d phase 3)

Written by Codex from the Plan 8d design; reviewed.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Map preview with draggable pins in change sets

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`
- Modify: `packages/ui/src/assistant.tsx`
- Create: `packages/ui/src/pin-preview.tsx`
- Modify: `packages/ui/src/style.css`

`PinPreview` is a small self-contained view: the `<img>` plus absolutely positioned pin buttons and an SVG layer for move arrows. The atlas uses Leaflet, which is too heavy for a card.
- Proposed pins move by pointer drag or the arrow keys.
- Each drop calls `setPinPosition` and saves the set.
- Results of a set accepted completely stay visible (`finish`) until the tab is left.

The e2e checks the saved coordinates through `WorldStore`, not the mirror file, because the test swaps `world.sqlite` earlier on. The mirror then sees `Starter map.map.json` as edited by hand and leaves it alone.

- [ ] **Step 1: Implement**

Change `packages/ui/src/assistant.tsx`:

````diff
--- a/packages/ui/src/assistant.tsx
+++ b/packages/ui/src/assistant.tsx
@@ -3,11 +3,12 @@ import { useEffect, useRef, useState } from 'react';
 import * as C from '@worldstack/core';
 import {
   applyChangeSet, changeSetWriter, createRequest, dropChangeSet, handleMcp, listChangeSets, loadSettings, previewChangeSet, providerChat,
-  recentGenerated, remainingOps, runAgent, saveChangeSet, storeSettings, worldPrompt, worldTools, type Card, type ChangeSet, type Extension,
+  recentGenerated, remainingOps, runAgent, saveChangeSet, setPinPosition, storeSettings, worldPrompt, worldTools, type Card, type ChangeSet, type Extension,
   type Message, type Op, type OpPreview, type OpResult, type ProviderKind, type ProviderStatus, type Tool,
 } from '@worldstack/ai';
 import { Icon } from './icon.js';
 import { ChatMarkdown } from './markdown.js';
+import { PinPreview } from './pin-preview.js';
 import type { Context } from './workspace.js';
 import { RulesSettings } from './rules.js';
 import { CardView, PartySettings, seedsFor, useTable } from './table.js';
@@ -186,35 +187,68 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
   );
 }
 
+type Done = OpResult & { title: string };
+function Results({ items }: { items: Done[] }) {
+  return (
+    <ul className="results" aria-label="Results">
+      {items.map((r) => <li key={r.op} className={r.status}>{r.title}: {r.status === 'applied' ? 'done' : r.message}</li>)}
+    </ul>
+  );
+}
+
 function Proposals({ ctx, proposals, refresh }: { ctx: Context; proposals: ChangeSet[]; refresh: () => void }) {
-  if (!proposals.length) return <p>No pending proposals.</p>;
-  return <>{proposals.map((set) => <ChangeSetCard key={set.id} ctx={ctx} set={set} refresh={refresh} />)}</>;
+  // Results of sets that were accepted completely stay visible until the tab is left.
+  const [finished, setFinished] = useState<{ id: string; title: string; items: Done[] }[]>([]);
+  return (
+    <>
+      {finished.filter((f) => !proposals.some((p) => p.id === f.id)).map((f) => (
+        <article key={f.id} className="proposal">
+          <h3>Accepted: {f.title}</h3>
+          <Results items={f.items} />
+        </article>
+      ))}
+      {!proposals.length && <p>No pending proposals.</p>}
+      {proposals.map((set) => (
+        <ChangeSetCard
+          key={set.id}
+          ctx={ctx}
+          set={set}
+          refresh={refresh}
+          finish={(items) => setFinished((was) => [...was.filter((f) => f.id !== set.id), { id: set.id, title: summary(set.ops), items }])}
+        />
+      ))}
+    </>
+  );
 }
 
 const NOUNS: Record<Op['kind'], [string, string]> = {
   edit: ['edit', 'edits'], entity: ['new entity', 'new entities'], type: ['new type', 'new types'], fields: ['field change', 'field changes'],
   page: ['page change', 'page changes'], rename: ['rename', 'renames'], trash: ['move to trash', 'moves to trash'],
-  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'],
+  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'], pins: ['pin', 'pins'],
 };
 function summary(ops: Op[]): string {
   const counts = new Map<Op['kind'], number>();
-  for (const op of ops) counts.set(op.kind, (counts.get(op.kind) ?? 0) + 1);
+  // A pins operation counts each pin it adds, moves or removes.
+  const size = (op: Op) => (op.kind === 'pins' ? (op.add?.length ?? 0) + (op.move?.length ?? 0) + (op.remove?.length ?? 0) : 1);
+  for (const op of ops) counts.set(op.kind, (counts.get(op.kind) ?? 0) + size(op));
   return [...counts].map(([kind, n]) => `${n} ${NOUNS[kind][n === 1 ? 0 : 1]}`).join(', ');
 }
 /** Page and field edits need the entity's permission; anything that changes the index needs world edit rights. */
 function allowed(ctx: Context, op: Op, entityId?: string): boolean {
-  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' ? ctx.can(entityId) : ctx.can();
+  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' || op.kind === 'pins' ? ctx.can(entityId) : ctx.can();
 }
 
-function ChangeSetCard({ ctx, set, refresh }: { ctx: Context; set: ChangeSet; refresh: () => void }) {
+function ChangeSetCard({ ctx, set, refresh, finish }: { ctx: Context; set: ChangeSet; refresh: () => void; finish: (items: Done[]) => void }) {
   const [previews, setPreviews] = useState<OpPreview[]>();
   const [picked, pick] = useState<Set<string>>(() => new Set(set.ops.map((op) => op.id)));
-  const [done, setDone] = useState<(OpResult & { title: string })[]>([]);
+  const [done, setDone] = useState<Done[]>([]);
   useEffect(() => ctx.run(async () => setPreviews(await previewChangeSet(ctx.world, set))), [set, ctx.revision]);
   const accept = (ids: string[]) => ctx.run(async () => {
     const titles = new Map(set.ops.map((op, i) => [op.id, previews?.[i]?.title ?? op.kind]));
     const results = await applyChangeSet(ctx.world, set, ids, (op, id) => allowed(ctx, op, id));
-    setDone(results.filter((r) => ids.includes(r.op)).map((r) => ({ ...r, title: titles.get(r.op)! })));
+    const items = results.filter((r) => ids.includes(r.op)).map((r) => ({ ...r, title: titles.get(r.op)! }));
+    setDone(items);
+    finish(items);
     // Unticked and failed operations stay for another look; the set leaves once nothing is left.
     const rest = remainingOps(set, results);
     if (rest.length) await saveChangeSet(ctx.world, { ...set, ops: rest });
@@ -228,11 +262,7 @@ function ChangeSetCard({ ctx, set, refresh }: { ctx: Context; set: ChangeSet; re
       <h3>{summary(set.ops)}</h3>
       {set.note && <p>{set.note}</p>}
       <small>From {set.author === 'mcp' ? 'an external assistant (MCP)' : 'the assistant'}</small>
-      {done.length > 0 && (
-        <ul className="results" aria-label="Results">
-          {done.map((r) => <li key={r.op} className={r.status}>{r.title}: {r.status === 'applied' ? 'done' : r.message}</li>)}
-        </ul>
-      )}
+      {done.length > 0 && <Results items={done} />}
       <ul className="ops">
         {set.ops.map((op, i) => {
           const p = previews?.[i];
@@ -248,6 +278,19 @@ function ChangeSetCard({ ctx, set, refresh }: { ctx: Context; set: ChangeSet; re
               </label>
               {p?.stale && <p role="alert">Changed since this was proposed. The diff shows the result of merging with the current version.</p>}
               {p?.problems.map((x) => <p key={x} role="alert">{x}</p>)}
+              {p?.map && (
+                <>
+                  <PinPreview
+                    ctx={ctx}
+                    map={p.map}
+                    move={op.kind === 'pins' && ctx.can(op.mapId) ? (pin, x, y) => ctx.run(async () => {
+                      await saveChangeSet(ctx.world, setPinPosition(set, op.id, pin, x, y));
+                      refresh();
+                    }) : undefined}
+                  />
+                  {ctx.sync && <small>Pins are visible to players in this synced world.</small>}
+                </>
+              )}
               {p && p.diff.some((l) => l.op !== ' ') && (
                 <pre>{p.diff.filter((l) => l.op !== ' ').map((l, j) => <span key={j} className={l.op === '+' ? 'add' : 'del'}>{l.op} {l.text}{'\n'}</span>)}</pre>
               )}
````

Create `packages/ui/src/pin-preview.tsx`:

````tsx
// packages/ui/src/pin-preview.tsx
import { useEffect, useRef, useState } from 'react';
import type { OpPreview } from '@worldstack/ai';
import type { Context } from './workspace.js';

type MapPreview = NonNullable<OpPreview['map']>;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** A map with a pins operation drawn on it: existing pins dimmed, proposed ones highlighted and, with `move`, draggable. */
export function PinPreview({ ctx, map, move }: { ctx: Context; map: MapPreview; move?: ((pin: string, x: number, y: number) => void) | undefined }) {
  const [url, setUrl] = useState<string | null>();
  const [drag, setDrag] = useState<{ pin: string; x: number; y: number }>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!map.hash) return;
    let live = true;
    let made = '';
    setUrl(undefined);
    ctx.world
      .readAsset(map.hash)
      .then((bytes) => {
        made = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
        if (live) setUrl(made);
        else URL.revokeObjectURL(made);
      })
      // Not downloaded yet, or no access: the pins still show on a blank area.
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [map.hash]);
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const drop = () => {
    if (drag) move?.(drag.pin, drag.x, drag.y);
    setDrag(undefined);
  };
  const shown = (p: MapPreview['pins'][number]) => (drag?.pin === p.pin ? drag : p);
  return (
    <div
      className={'pin-preview' + (url ? '' : ' blank')}
      ref={box}
      onPointerMove={(e) => drag && setDrag({ pin: drag.pin, ...at(e) })}
      onPointerUp={drop}
      onPointerCancel={() => setDrag(undefined)}
    >
      {url && <img src={url} alt="" draggable={false} />}
      {!map.hash && <p>This map has no image.</p>}
      {url === null && <p>The map image isn't available on this computer.</p>}
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        {map.pins.map((p) => p.from && <line key={p.pin} x1={p.from[0]} y1={p.from[1]} x2={shown(p).x} y2={shown(p).y} />)}
      </svg>
      {map.pins.map((p) => {
        const { x, y } = shown(p);
        const movable = !!move && (p.state === 'add' || p.state === 'move');
        return (
          <button
            key={p.pin}
            type="button"
            className={'pin ' + p.state}
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            title={p.name}
            aria-label={`${p.name}: ${{ keep: 'existing pin', add: 'new pin', move: 'moved pin', remove: 'removed pin' }[p.state]}${movable ? ', drag or use the arrow keys to adjust' : ''}`}
            onPointerDown={movable ? (e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ pin: p.pin, x, y });
            } : undefined}
            onKeyDown={movable ? (e) => {
              const step = e.shiftKey ? 0.05 : 0.01;
              const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
              if (!d) return;
              e.preventDefault();
              move!(p.pin, clamp(x + d[0]!), clamp(y + d[1]!));
            } : undefined}
          >
            {p.state !== 'keep' && <span>{p.name}</span>}
          </button>
        );
      })}
    </div>
  );
}
````

Change `packages/ui/src/style.css`:

````diff
--- a/packages/ui/src/style.css
+++ b/packages/ui/src/style.css
@@ -1617,3 +1617,18 @@ dialog[open]::backdrop {
 .assistant .proposal .ops label { display: flex; gap: 6px; align-items: baseline; font-weight: 600; }
 .assistant .proposal .results { margin: 6px 0; padding-left: 1.2em; font-size: 13px; }
 .assistant .proposal .results .failed, .assistant .proposal .results .skipped { color: #a3392f; }
+/* Pin previews in change sets (plan 8d) */
+.pin-preview { position: relative; max-width: 100%; margin: 6px 0; user-select: none; touch-action: none; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
+.pin-preview.blank { aspect-ratio: 4 / 3; background: var(--surface); }
+.pin-preview.blank p { margin: 8px; font-size: 12px; opacity: 0.8; }
+.pin-preview img { display: block; width: 100%; height: auto; }
+.pin-preview svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
+.pin-preview line { stroke: #c08a2a; stroke-width: 2; stroke-dasharray: 4 3; vector-effect: non-scaling-stroke; }
+.pin-preview .pin { position: absolute; width: 12px; height: 12px; padding: 0; transform: translate(-50%, -50%); border: 2px solid #fff; border-radius: 50%; background: #777; opacity: 0.55; box-shadow: 0 0 0 1px #0006; }
+.pin-preview .pin.add, .pin-preview .pin.move { opacity: 1; cursor: grab; }
+.pin-preview .pin.add { background: #3f8a4a; }
+.pin-preview .pin.move { background: #c08a2a; }
+.pin-preview .pin.remove { opacity: 1; background: #a3392f; }
+.pin-preview .pin:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
+.pin-preview .pin span { position: absolute; left: 14px; top: -5px; padding: 0 4px; border-radius: 3px; font-size: 11px; white-space: nowrap; background: var(--bg); pointer-events: none; }
+.pin-preview .pin.remove span { text-decoration: line-through; }
````

- [ ] **Step 2: Extend the desktop end-to-end test**

Change `apps/desktop/test/editor.spec.ts`:

````diff
--- a/apps/desktop/test/editor.spec.ts
+++ b/apps/desktop/test/editor.spec.ts
@@ -507,7 +507,38 @@ test('create, link, date, snapshot and reopen', async ({ page }) => {
     await changes.getByText('Reject').click();
     await expect(page.locator('.assistant')).toContainText('No pending proposals.');
     await page.getByRole('button', { name: 'Chat', exact: true }).click();
+    // Pins: a new entity and its pin in one change set; the GM nudges the pin before accepting.
+    const mapFile = join(dir, 'Map', 'Starter map.md');
+    await expect.poll(() => readFile(mapFile, 'utf8').catch(() => '')).toMatch(/^id: /m);
+    const starter = /^id: (\S+)$/m.exec(await readFile(mapFile, 'utf8'))![1]!;
+    replies = [
+      sse({ choices: [{ delta: { tool_calls: [call(0, 'propose_entity', { type: 'Character', markdown: '---\nname: Pier Warden\n---\n' })] }, finish_reason: 'tool_calls' }] }),
+      sse({ choices: [{ delta: { tool_calls: [call(0, 'propose_pins', { map: starter, add: [{ entity: 'ref:e1', x: 0.2, y: 0.2 }] })] }, finish_reason: 'tool_calls' }] }),
+      sse({ choices: [{ delta: { content: 'Pinned.' }, finish_reason: 'stop' }] }),
+    ];
+    await page.getByLabel('Ask the assistant').fill('Put a warden on the pier');
+    await page.getByLabel('Ask the assistant').press('Enter');
+    await expect(page.locator('.assistant .log')).toContainText('Pinned.');
+    await page.getByRole('button', { name: 'Proposals · 1' }).click();
+    await expect(changes.locator('h3')).toHaveText('1 new entity, 1 pin');
+    await expect(changes.locator('.pin-preview img')).toBeVisible();
+    await expect(changes.locator('.pin-preview .pin.keep')).toHaveCount(1);
+    const newPin = changes.getByLabel(/^Pier Warden: new pin/);
+    await newPin.press('Shift+ArrowRight');
+    await expect(newPin).toHaveAttribute('style', /left: 25%/);
+    await newPin.press('Shift+ArrowRight');
+    await expect(newPin).toHaveAttribute('style', /left: 30%/);
+    await changes.getByText('Accept all').click();
+    await expect(changes.locator('h3')).toHaveText('Accepted: 1 new entity, 1 pin');
+    await expect(changes.getByLabel('Results')).toContainText('Pins on Starter map: done');
+    await expect(page.locator('.assistant')).toContainText('No pending proposals.');
+    await page.getByRole('button', { name: 'Chat', exact: true }).click();
     await page.getByTitle('Close world').click();
+    // The accepted pin is saved where the GM dropped it.
+    const saved = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
+    const pins = await saved.withEntity(starter, (doc) => doc.getMap('map').toJSON() as Record<string, { coordinates?: number[] }>);
+    expect(Object.values(pins).map((p) => p.coordinates)).toContainEqual([0.3, 0.2]);
+    await saved.close();
     expect(errors).toEqual([]);
   } finally {
     for (const db of dbs.values()) await db.close().catch(() => {});
````

- [ ] **Step 3: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 12 files, 69 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: 1 passed, 1 skipped (the native spec needs `NATIVE=1`).

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/test/editor.spec.ts packages/ui/src/assistant.tsx packages/ui/src/pin-preview.tsx packages/ui/src/style.css
git commit -m "feat(ui): map preview with draggable pins in change sets (plan 8d phase 3)

Results of a fully accepted set stay visible until the tab is left.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Manual check (phase 3)**

Open a world with a map that has an image. Ask a live model: "Add the three ports from the Coast page as locations and pin them on the Coast map." Confirm one set with three new entities and three pins, drag one pin, accept, and check the pins on the map.

- [ ] **Docs and PR (phase 3)**

In `apps/desktop/README.md`, add to the Assistant section: "It can read your maps and propose pins, including pins for entities it proposes in the same answer. The proposal shows the map with existing pins dimmed and the new ones highlighted; drag a pin (or use the arrow keys) to adjust it before accepting. Pins are visible to players in a synced world." Update the `docs/HANDOFF.md` test count (`ai` 69). Commit (`docs: map pins (plan 8d phase 3)`), then push and open the PR against `feat/plan-8d-2-change-sets`.

---

## Phase 4 — Vision

### Task 8: Image message parts, image budget and text-only fallback

**Files:**
- Modify: `packages/ai/src/agent.ts`
- Modify: `packages/ai/src/anthropic.ts`
- Modify: `packages/ai/src/mcp.ts`
- Modify: `packages/ai/src/openai.ts`
- Modify: `packages/ai/src/types.ts`
- Modify: `packages/ai/test/agent.test.ts`
- Modify: `packages/ai/test/anthropic.test.ts`
- Modify: `packages/ai/test/mcp.test.ts`
- Modify: `packages/ai/test/openai.test.ts`
- Modify: `packages/ai/test/rules.test.ts`
- Modify: `packages/ai/test/table.test.ts`
- Modify: `packages/ui/src/assistant.tsx`

`Tool.run` may now return `{ text, images }`.
- The agent stores tool images on the `tool_result` part, enforces the 20-image budget, and retries once when the provider rejects images (400/422 mentioning images) or a request is too large (413, using `shrink`).
- Only the newest, not yet answered message is changed for the retry; earlier history stays append-only.
- The UI's `openRule` and the rules/table test helpers are updated for the new return type.
---

- [ ] **Step 1: Write the tests**

Change `packages/ai/test/agent.test.ts`:

````diff
--- a/packages/ai/test/agent.test.ts
+++ b/packages/ai/test/agent.test.ts
@@ -1,7 +1,7 @@
 // packages/ai/test/agent.test.ts
 import { describe, expect, it } from 'vitest';
-import { providerChat, runAgent } from '../src/agent.js';
-import type { AiPort, Chat, Tool, Turn } from '../src/types.js';
+import { countImages, MAX_IMAGES, providerChat, runAgent } from '../src/agent.js';
+import type { AiPort, Chat, ImagePart, Message, Tool, Turn } from '../src/types.js';
 
 const scripted = (turns: Turn[]): Chat => async (_req, _signal, onText) => {
   const t = turns.shift();
@@ -78,3 +78,78 @@ describe('providerChat', () => {
     expect(text).toEqual(['Hi']);
   });
 });
+
+describe('agent images', () => {
+  const image: ImagePart = { type: 'image', mediaType: 'image/png', data: 'YQ==' };
+  const note = '[image omitted: this model cannot read images]';
+  const latest: Message = { role: 'user', parts: [
+    image, { type: 'tool_result', id: 'x', content: 'map', isError: false, images: [image, image] },
+  ] };
+  const done: Turn = { text: '', calls: [], stop: 'end' };
+  const options = { ...base, messages: [latest], signal: new AbortController().signal, onText: () => {}, onTool: () => {} };
+
+  it('counts earlier images and enforces the limit within a batch of tool calls', async () => {
+    const view: Tool = { ...echo, run: async () => ({ text: 'map', images: [image] }) };
+    const seen: unknown[] = [];
+    const out = await runAgent({
+      ...options, tools: [view], messages: [latest, { role: 'user', parts: Array(16).fill(image) }],
+      chat: scripted([{ text: '', stop: 'tool', calls: ['1', '2'].map((id) => ({ id, name: 'echo', input: {} })) }, done]),
+      onTool: (_, result) => seen.push(result),
+    });
+    expect(countImages(out.messages)).toBe(MAX_IMAGES);
+    expect(seen).toEqual([
+      { content: 'map', isError: false, images: [image] },
+      { content: 'This conversation already has 20 images. Start a new conversation to look at more.', isError: true },
+    ]);
+    expect(out.messages[3]!.parts).toMatchObject(seen);
+  });
+
+  it('sends one omission per image when vision is off', async () => {
+    await runAgent({ ...options, vision: false, chat: async ({ messages }) => {
+      expect(messages[0]!.parts).toEqual([
+        { type: 'text', text: note },
+        { type: 'tool_result', id: 'x', content: ['map', note, note].join('\n'), isError: false },
+      ]);
+      return done;
+    } });
+    expect(countImages([latest])).toBe(3);
+  });
+
+  it.each(['400 unsupported image', '422 multimodal unsupported', '413'])('retries %s once', async (reason) => {
+    const earlier: Message = { role: 'user', parts: [image] };
+    const sent: Message[][] = [];
+    let rejected = 0;
+    const small = { ...image, data: 'Yg==' };
+    const out = await runAgent({
+      ...options, messages: [earlier, latest], onVisionRejected: () => rejected++, shrink: async () => small,
+      chat: async ({ messages }) => {
+        sent.push(messages);
+        if (sent.length === 1) throw new Error(reason);
+        return done;
+      },
+    });
+    expect(sent).toHaveLength(2);
+    expect(sent[0]).toEqual([earlier, latest]);
+    // History stays as it was; after a rejection every image is sent as the note, earlier ones too.
+    expect(out.messages[0]).toBe(earlier);
+    if (reason === '413') expect(sent[1]![0]).toBe(earlier);
+    else expect(sent[1]![0]!.parts).toEqual([{ type: 'text', text: note }]);
+    expect(rejected).toBe(reason === '413' ? 0 : 1);
+    expect(sent[1]![1]).toEqual(out.messages[1]);
+    if (reason === '413') {
+      expect(sent[1]![1]!.parts).toMatchObject([small, { images: [small, small] }]);
+    } else {
+      expect(countImages([sent[1]![1]!])).toBe(0);
+      expect(sent[1]![1]!.parts[0]).toEqual({ type: 'text', text: note });
+    }
+  });
+
+  it.each(['400 invalid model', '500 image', '413', '400 image'])('bounds retries for %s', async (reason) => {
+    let calls = 0;
+    await expect(runAgent({ ...options, chat: async () => {
+      calls++;
+      throw new Error(reason);
+    } })).rejects.toThrow(reason);
+    expect(calls).toBe(reason === '400 image' ? 2 : 1);
+  });
+});
````

Change `packages/ai/test/anthropic.test.ts`:

````diff
--- a/packages/ai/test/anthropic.test.ts
+++ b/packages/ai/test/anthropic.test.ts
@@ -74,3 +74,16 @@ it('reports refusals, invalid tool JSON and stream errors', () => {
   expect(r.turn()).toMatchObject({ stop: 'refusal', calls: [{ id: 'x', input: { invalidJson: '{"query":' } }] });
   expect(() => anthropic.reader(() => {}).push({ event: 'error', data: JSON.stringify({ type: 'error', error: { message: 'Overloaded' } }) })).toThrow('Overloaded');
 });
+
+it('preserves pasted image order and nests tool images after the result text', () => {
+  const image = { type: 'image', mediaType: 'image/png', data: 'YQ==' } as const;
+  const block = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } };
+  const text = { type: 'text', text: 'map' } as const;
+  expect(anthropic.body({ ...request, messages: [
+    { role: 'user', parts: [image, text, image] },
+    { role: 'user', parts: [{ type: 'tool_result', id: 'a', content: 'map', isError: false, images: [image] }] },
+  ] })).toMatchObject({ messages: [
+    { role: 'user', content: [block, text, block] },
+    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false, content: [text, block] }] },
+  ] });
+});
````

Change `packages/ai/test/mcp.test.ts`:

````diff
--- a/packages/ai/test/mcp.test.ts
+++ b/packages/ai/test/mcp.test.ts
@@ -37,3 +37,14 @@ it('returns JSON-RPC errors', async () => {
   expect((await call({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nope' } })).error.code).toBe(-32602);
   expect((await call({ jsonrpc: '2.0', id: 8, method: 'resources/list' })).error.code).toBe(-32601);
 });
+
+it('returns image content after the tool text', async () => {
+  const view: Tool = {
+    name: 'view', description: '', schema: {},
+    run: async () => ({ text: 'map', images: [{ type: 'image', mediaType: 'image/png', data: 'YQ==' }] }),
+  };
+  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view' } });
+  expect(JSON.parse((await handleMcp(body, [view], info))!).result).toEqual({
+    content: [{ type: 'text', text: 'map' }, { type: 'image', data: 'YQ==', mimeType: 'image/png' }], isError: false,
+  });
+});
````

Change `packages/ai/test/openai.test.ts`:

````diff
--- a/packages/ai/test/openai.test.ts
+++ b/packages/ai/test/openai.test.ts
@@ -49,3 +49,26 @@ it('assembles streamed text and tool calls, including servers that omit ids', ()
   });
   expect(() => openai.reader(() => {}).push({ event: 'message', data: '{"error":{"message":"bad model"}}' })).toThrow('bad model');
 });
+
+it('keeps pasted images inline and collects tool images once after all tool messages', () => {
+  const png = { type: 'image', mediaType: 'image/png', data: 'YQ==' } as const;
+  const jpeg = { type: 'image', mediaType: 'image/jpeg', data: 'Yg==' } as const;
+  const a = { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } };
+  const b = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,Yg==' } };
+  const text = { type: 'text', text: 'compare' } as const;
+  expect(openai.body({ ...request, messages: [
+    { role: 'user', parts: [jpeg, text, png] },
+    { role: 'user', parts: [
+      { type: 'tool_result', id: '1', content: 'one', isError: false, images: [png] },
+      { type: 'tool_result', id: '2', content: 'two', isError: false, images: [jpeg] },
+      { type: 'tool_result', id: '3', content: 'three', isError: false },
+    ] },
+  ] })).toMatchObject({ messages: [
+    { role: 'system', content: request.system },
+    { role: 'user', content: [b, text, a] },
+    { role: 'tool', tool_call_id: '1', content: 'one' },
+    { role: 'tool', tool_call_id: '2', content: 'two' },
+    { role: 'tool', tool_call_id: '3', content: 'three' },
+    { role: 'user', content: [{ type: 'text', text: 'Images from the tool results above, in order.' }, a, b] },
+  ] });
+});
````

Change `packages/ai/test/rules.test.ts`:

````diff
--- a/packages/ai/test/rules.test.ts
+++ b/packages/ai/test/rules.test.ts
@@ -103,7 +103,7 @@ describe('tools', () => {
     await importDocument(db, fetch, 'srd-2024');
     await importDocument(db, fetch, 'tob');
     const tools = rulesTools(db);
-    const run = async (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
+    const run = async (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input) as Promise<string>;
     return { db, run };
   }
 
````

Change `packages/ai/test/table.test.ts`:

````diff
--- a/packages/ai/test/table.test.ts
+++ b/packages/ai/test/table.test.ts
@@ -164,7 +164,7 @@ describe('table tools', () => {
     await world.saveBattleMap({ id: 'b1', name: 'Docks', image: 'a'.repeat(64), tags: ['docks', 'night'], grid: null, tokens: [] });
     const cards: unknown[] = [];
     const tools = tableTools({ world, rules, levels: async () => [1, 1, 1, 1], onCard: (c) => void cards.push(c) });
-    const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
+    const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input) as Promise<string>;
 
     const rating = JSON.parse(await run('rate_encounter', { monsters: [{ id: 'srd-2024_gray-ooze', count: 2 }] }));
     // Four level-1 characters: low 200, moderate 300. Two oozes at 100 XP fit the low budget.
````

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/agent.test.ts test/anthropic.test.ts test/mcp.test.ts test/openai.test.ts test/rules.test.ts test/table.test.ts`
Expected: FAIL (the code under test does not exist yet).

- [ ] **Step 3: Implement**

Change `packages/ai/src/agent.ts`:

````diff
--- a/packages/ai/src/agent.ts
+++ b/packages/ai/src/agent.ts
@@ -2,11 +2,49 @@
 import { anthropic } from './anthropic.js';
 import { openai } from './openai.js';
 import { sseParser } from './sse.js';
-import type { AiPort, Chat, ChatRequest, Message, Part, ProviderKind, Tool, ToolCall } from './types.js';
+import type { AiPort, Chat, ChatRequest, ImagePart, Message, Part, ProviderKind, Tool, ToolCall } from './types.js';
 
 /** Tool results longer than this are cut; the model is told so. */
 export const MAX_TOOL_RESULT = 20_000;
 export const MAX_STEPS = 12;
+export const MAX_IMAGES = 20;
+const OMITTED = '[image omitted: this model cannot read images]';
+
+export function countImages(messages: Message[]): number {
+  let count = 0;
+  for (const m of messages) {
+    if (m.role !== 'user') continue;
+    for (const p of m.parts) {
+      if (p.type === 'image') count++;
+      if (p.type === 'tool_result') count += p.images?.length ?? 0;
+    }
+  }
+  return count;
+}
+
+function omitImages(m: Message): Message {
+  if (m.role !== 'user') return m;
+  const parts = m.parts.map((p): Part => {
+    if (p.type === 'image') return { type: 'text', text: OMITTED };
+    if (p.type !== 'tool_result' || !p.images?.length) return p;
+    const { images, ...result } = p;
+    return { ...result, content: p.content + ('\n' + OMITTED).repeat(images.length) };
+  });
+  return { ...m, parts };
+}
+
+async function shrinkImages(m: Message, shrink: NonNullable<AgentOptions['shrink']>): Promise<Message> {
+  const parts: Part[] = [];
+  for (const p of m.parts) {
+    if (p.type === 'image') parts.push(await shrink(p));
+    else if (p.type === 'tool_result' && p.images?.length) {
+      const images: ImagePart[] = [];
+      for (const image of p.images) images.push(await shrink(image));
+      parts.push({ ...p, images });
+    } else parts.push(p);
+  }
+  return { ...m, parts };
+}
 
 export function providerChat(port: AiPort, kind: ProviderKind): Chat {
   const adapter = kind === 'anthropic' ? anthropic : openai;
@@ -33,9 +71,12 @@ export interface AgentOptions extends Omit<ChatRequest, 'tools' | 'messages'> {
   tools: Tool[];
   messages: Message[];
   maxSteps?: number;
+  vision?: boolean;
+  onVisionRejected?: () => void;
+  shrink?: (image: ImagePart) => Promise<ImagePart>;
   signal: AbortSignal;
   onText(text: string): void;
-  onTool(call: ToolCall, result: { content: string; isError: boolean }): void;
+  onTool(call: ToolCall, result: { content: string; isError: boolean; images?: ImagePart[] }): void;
   /** Called after each assistant turn, before its tools run. */
   onTurn?(): void;
 }
@@ -49,13 +90,34 @@ export async function runAgent(o: AgentOptions): Promise<AgentResult> {
   const messages = [...o.messages];
   const tools = new Map(o.tools.map((t) => [t.name, t]));
   const specs = o.tools.map(({ name, description, schema }) => ({ name, description, schema }));
-  for (let step = 0; step < (o.maxSteps ?? MAX_STEPS); step++) {
+  // Once the provider rejects images, the rest of this run is text-only too.
+  let blind = o.vision === false;
+  const send = () => {
     o.signal.throwIfAborted();
-    const turn = await o.chat(
-      { system: o.system, model: o.model, task: o.task, maxTokens: o.maxTokens, tools: specs, messages },
+    const history = blind ? messages.map(omitImages) : [...messages];
+    return o.chat(
+      { system: o.system, model: o.model, task: o.task, maxTokens: o.maxTokens, tools: specs, messages: history },
       o.signal,
       o.onText,
     );
+  };
+  for (let step = 0; step < (o.maxSteps ?? MAX_STEPS); step++) {
+    let turn;
+    try {
+      turn = await send();
+    } catch (e) {
+      const latest = messages.at(-1);
+      if (o.signal.aborted || blind || !latest || !countImages([latest])) throw e;
+      const reason = e instanceof Error ? e.message : String(e);
+      if (/\b4(00|22)\b/.test(reason) && /image|vision|multimodal|image_url/i.test(reason)) {
+        messages[messages.length - 1] = omitImages(latest);
+        blind = true;
+        o.onVisionRejected?.();
+      } else if (o.shrink && /\b413\b|too large|request_too_large/i.test(reason)) {
+        messages[messages.length - 1] = await shrinkImages(latest, o.shrink);
+      } else throw e;
+      turn = await send();
+    }
     const parts: Part[] = [];
     if (turn.text) parts.push({ type: 'text', text: turn.text });
     for (const c of turn.calls) parts.push({ type: 'tool_call', ...c });
@@ -64,24 +126,35 @@ export async function runAgent(o: AgentOptions): Promise<AgentResult> {
     if (turn.stop === 'refusal') return { messages, stop: 'refusal' };
     if (!turn.calls.length) return { messages, stop: turn.stop === 'length' ? 'length' : 'end' };
     const results: Part[] = [];
+    let imageCount = countImages(messages);
     for (const call of turn.calls) {
       o.signal.throwIfAborted();
       let content: string;
+      let images: ImagePart[] | undefined;
       let isError = false;
       try {
         const tool = tools.get(call.name);
         if (!tool) throw new Error(`No tool named ${call.name}`);
-        content = await tool.run(call.input, o.signal);
+        const output = await tool.run(call.input, o.signal);
+        content = typeof output === 'string' ? output : output.text;
+        if (typeof output !== 'string' && output.images.length) {
+          if (imageCount + output.images.length > MAX_IMAGES)
+            throw new Error('This conversation already has 20 images. Start a new conversation to look at more.');
+          images = output.images;
+          imageCount += images.length;
+        }
       } catch (e) {
         if (o.signal.aborted) throw e;
         content = e instanceof Error ? e.message : String(e);
         isError = true;
       }
       if (content.length > MAX_TOOL_RESULT) content = content.slice(0, MAX_TOOL_RESULT) + '\n…(cut; ask for less)';
-      o.onTool(call, { content, isError });
-      results.push({ type: 'tool_result', id: call.id, content, isError });
+      const result = { content, isError, ...(images && { images }) };
+      o.onTool(call, result);
+      results.push({ type: 'tool_result', id: call.id, ...result });
     }
-    messages.push({ role: 'user', parts: results });
+    const message: Message = { role: 'user', parts: results };
+    messages.push(blind ? omitImages(message) : message);
   }
   return { messages, stop: 'steps' };
 }
````

Change `packages/ai/src/anthropic.ts`:

````diff
--- a/packages/ai/src/anthropic.ts
+++ b/packages/ai/src/anthropic.ts
@@ -1,18 +1,24 @@
 // packages/ai/src/anthropic.ts
 import type { SseEvent } from './sse.js';
-import type { ChatRequest, Message, Stop, Turn } from './types.js';
+import type { ChatRequest, ImagePart, Message, Stop, Turn } from './types.js';
 
 export interface Adapter {
   body(req: ChatRequest): unknown;
   reader(onText: (text: string) => void): { push(e: SseEvent): void; turn(): Turn };
 }
 
+function imageBlock(image: ImagePart) {
+  return { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } };
+}
+
 function content(m: Message): unknown[] {
   if (m.raw?.kind === 'anthropic') return m.raw.blocks;
   return m.parts.flatMap((p): unknown[] => {
     if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : [];
+    if (p.type === 'image') return [imageBlock(p)];
     if (p.type === 'tool_call') return [{ type: 'tool_use', id: p.id, name: p.name, input: p.input }];
-    return [{ type: 'tool_result', tool_use_id: p.id, content: p.content, is_error: p.isError }];
+    const content = p.images?.length ? [{ type: 'text', text: p.content }, ...p.images.map(imageBlock)] : p.content;
+    return [{ type: 'tool_result', tool_use_id: p.id, content, is_error: p.isError }];
   });
 }
 
````

Change `packages/ai/src/mcp.ts`:

````diff
--- a/packages/ai/src/mcp.ts
+++ b/packages/ai/src/mcp.ts
@@ -32,7 +32,10 @@ export async function handleMcp(body: string, tools: Tool[], info: { name: strin
       const tool = tools.find((t) => t.name === params.name);
       if (!tool) return error(id, -32602, `Unknown tool: ${String(params.name)}`);
       try {
-        return result(id, { content: [{ type: 'text', text: await tool.run(params.arguments ?? {}) }], isError: false });
+        const output = await tool.run(params.arguments ?? {});
+        const { text, images } = typeof output === 'string' ? { text: output, images: [] } : output;
+        const content = [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mediaType }))];
+        return result(id, { content, isError: false });
       } catch (e) {
         return result(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
       }
````

Change `packages/ai/src/openai.ts`:

````diff
--- a/packages/ai/src/openai.ts
+++ b/packages/ai/src/openai.ts
@@ -1,6 +1,10 @@
 // packages/ai/src/openai.ts
 import type { Adapter } from './anthropic.js';
-import type { Stop } from './types.js';
+import type { ImagePart, Stop } from './types.js';
+
+function imageUrl(image: ImagePart) {
+  return { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } };
+}
 
 export const openai: Adapter = {
   body(req) {
@@ -18,9 +22,23 @@ export const openai: Adapter = {
         });
         continue;
       }
-      for (const p of m.parts)
-        if (p.type === 'tool_result') messages.push({ role: 'tool', tool_call_id: p.id, content: p.isError ? 'Error: ' + p.content : p.content });
-      if (text) messages.push({ role: 'user', content: text });
+      const images: ImagePart[] = [];
+      for (const p of m.parts) {
+        if (p.type !== 'tool_result') continue;
+        messages.push({ role: 'tool', tool_call_id: p.id, content: p.isError ? 'Error: ' + p.content : p.content });
+        if (p.images) images.push(...p.images);
+      }
+      if (images.length) {
+        messages.push({
+          role: 'user',
+          content: [{ type: 'text', text: 'Images from the tool results above, in order.' }, ...images.map(imageUrl)],
+        });
+      }
+      if (m.parts.some((p) => p.type === 'image')) {
+        const content = m.parts.filter((p) => p.type === 'text' || p.type === 'image')
+          .map((p) => p.type === 'image' ? imageUrl(p) : p);
+        messages.push({ role: 'user', content });
+      } else if (text) messages.push({ role: 'user', content: text });
     }
     return {
       model: req.model,
````

Change `packages/ai/src/types.ts`:

````diff
--- a/packages/ai/src/types.ts
+++ b/packages/ai/src/types.ts
@@ -4,10 +4,14 @@ import type { Db } from '@worldstack/storage';
 export type ProviderKind = 'anthropic' | 'openai';
 export type TaskClass = 'creative' | 'precise';
 
+export type ImagePart = { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string /* base64, no data: prefix */ };
+export type ToolOutput = { text: string; images: ImagePart[] };
+
 export type Part =
+  | ImagePart
   | { type: 'text'; text: string }
   | { type: 'tool_call'; id: string; name: string; input: unknown }
-  | { type: 'tool_result'; id: string; content: string; isError: boolean };
+  | { type: 'tool_result'; id: string; content: string; isError: boolean; images?: ImagePart[] };
 
 export interface Message {
   role: 'user' | 'assistant';
@@ -22,8 +26,8 @@ export interface ToolSpec {
   schema: Record<string, unknown>;
 }
 export interface Tool extends ToolSpec {
-  /** Returns text for the model. Throw to report an error the model can correct. */
-  run(input: unknown, signal?: AbortSignal): Promise<string>;
+  /** Returns text and optional images for the model. Throw to report an error the model can correct. */
+  run(input: unknown, signal?: AbortSignal): Promise<string | ToolOutput>;
 }
 
 export interface ToolCall {
````

Change `packages/ui/src/assistant.tsx`:

````diff
--- a/packages/ui/src/assistant.tsx
+++ b/packages/ui/src/assistant.tsx
@@ -50,7 +50,10 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
   // Reads the text with the same tool the model used, so the GM sees exactly what the model saw.
   const openRule = (id: string) => {
     const tool = all.tools.find((t) => t.name === 'get_rule');
-    if (tool) run(async () => setSource(await tool.run({ id })));
+    if (tool) run(async () => {
+      const out = await tool.run({ id });
+      setSource(typeof out === 'string' ? out : out.text);
+    });
   };
   const [proposals, setProposals] = useState<ChangeSet[]>([]);
   const refresh = () => run(async () => setProposals(await listChangeSets(world)));
````

- [ ] **Step 4: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 12 files, 81 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: 1 passed, 1 skipped (the native spec needs `NATIVE=1`).

- [ ] **Step 5: Commit**

```bash
git add packages/ai/src/agent.ts packages/ai/src/anthropic.ts packages/ai/src/mcp.ts packages/ai/src/openai.ts packages/ai/src/types.ts packages/ai/test/agent.test.ts packages/ai/test/anthropic.test.ts packages/ai/test/mcp.test.ts packages/ai/test/openai.test.ts packages/ai/test/rules.test.ts packages/ai/test/table.test.ts packages/ui/src/assistant.tsx
git commit -m "feat(ai): image message parts, image budget and text-only fallback (plan 8d phase 4)

Written by Codex from the Plan 8d design; reviewed. After a provider rejects
images, the rest of the run sends every image as a text note.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: View tools, image proposals and vision prompt

**Files:**
- Modify: `packages/ai/src/changes/engine.ts`
- Create: `packages/ai/src/changes/image.ts`
- Modify: `packages/ai/src/changes/ops.ts`
- Modify: `packages/ai/src/openai.ts`
- Modify: `packages/ai/src/prompts.ts`
- Modify: `packages/ai/src/table/tools.ts`
- Modify: `packages/ai/src/types.ts`
- Modify: `packages/ai/src/world-tools.ts`
- Modify: `packages/ai/test/openai.test.ts`
- Modify: `packages/ai/test/world-tools.test.ts`

- `packages/ai` decides what is drawn: which pins, whose names are hidden, tokens and region.
- The UI's `ImagePort` only draws what it is given, and reports failures as user-facing messages ("This image isn't available on this computer.", "Could not read this image (SVG, which is not supported).").
- `propose_image` uses attachments the UI stored as assets.
- `worldPrompt({ vision })` adds the view-tool guidance only for models that can see images.
---

- [ ] **Step 1: Write the tests**

Change `packages/ai/test/openai.test.ts`:

````diff
--- a/packages/ai/test/openai.test.ts
+++ b/packages/ai/test/openai.test.ts
@@ -72,3 +72,8 @@ it('keeps pasted images inline and collects tool images once after all tool mess
     { role: 'user', content: [{ type: 'text', text: 'Images from the tool results above, in order.' }, a, b] },
   ] });
 });
+
+it('separates the text blocks of a user turn', () => {
+  const body = openai.body({ ...request, messages: [{ role: 'user', parts: [{ type: 'text', text: 'What is this?' }, { type: 'text', text: '[image omitted]' }] }] }) as { messages: { content: unknown }[] };
+  expect(body.messages[1]!.content).toBe('What is this?\n\n[image omitted]');
+});
````

Change `packages/ai/test/world-tools.test.ts`:

````diff
--- a/packages/ai/test/world-tools.test.ts
+++ b/packages/ai/test/world-tools.test.ts
@@ -7,7 +7,7 @@ import * as C from '@worldstack/core';
 import { WorldStore } from '@worldstack/storage';
 import { nodePlatform } from '@worldstack/storage/node';
 import { changeSetWriter, listChangeSets } from '../src/changes/sets.js';
-import { worldTools } from '../src/world-tools.js';
+import { applyChangeSet, applyOp, isOp, previewChangeSet, tableTools, worldPrompt, worldTools, type ImagePort, type RenderRequest } from '../src/index.js';
 
 function textResult(result: unknown) {
   if (typeof result !== 'string') throw new Error('Expected a text result');
@@ -36,7 +36,7 @@ it('reads only visible entities and proposes instead of writing', async () => {
   const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input).then(textResult);
 
   expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_maps', 'read_map', 'list_trash',
-    'propose_edit', 'propose_entity', 'propose_type', 'propose_fields', 'propose_page', 'propose_rename', 'propose_trash', 'propose_restore', 'propose_type_change', 'propose_pins']);
+    'propose_image', 'propose_edit', 'propose_entity', 'propose_type', 'propose_fields', 'propose_page', 'propose_rename', 'propose_trash', 'propose_restore', 'propose_type_change', 'propose_pins']);
   expect(JSON.parse(await run('list_entities', {}))).toEqual([{ id: velk, name: 'Velk', type: 'Character' }]);
   expect(JSON.parse(await run('list_types', {}))[0].fields).toEqual([{ label: 'Title', kind: 'text' }]);
   expect(await run('read_entity', { id: velk })).toContain('name: Velk');
@@ -218,3 +218,134 @@ it('proposes one complete pin op, reports item errors and catches duplicates acr
   expect(C.mapPins(doc)).toEqual([['pin:' + pin, { type: 'Point', entityId: entity, coordinates: [0, 1] }]]);
   await world.close();
 });
+
+const pixel = { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } as const;
+const hash = 'a'.repeat(64);
+const other = 'b'.repeat(64);
+
+async function vision() {
+  const data = await setup();
+  const requests: RenderRequest[] = [];
+  const images: ImagePort = {
+    async render(req) {
+      requests.push(req);
+      return { image: pixel, width: 1, height: 1 };
+    },
+  };
+  const tools = worldTools({ world: data.world, images, visible: e => e.id !== data.hidden });
+  const view = (name: string, input: unknown) => tools.find(t => t.name === name)!.run(input);
+  return { ...data, requests, images, tools, view };
+}
+
+it('renders unrounded pins, omits missing targets and hides names on restricted pins', async () => {
+  const { world, entity, hidden, gone, requests, view, tools } = await vision();
+  expect(tools.some(t => t.name === 'propose_image')).toBe(false);
+  const doc = await world.createEntity(C.ensureMapType(world.index).id, 'Coast');
+  const map = C.entityMeta(doc).id;
+  await expect(view('view_map', { map })).rejects.toThrow('This map has no image. Use read_map for its pins.');
+  await expect(view('view_map', { map: entity })).rejects.toThrow('Expected a map');
+  await expect(view('view_map', { map: hidden })).rejects.toThrow('no entity');
+  doc.getMap('map').set('base', { kind: 'image', hash });
+  for (const entityId of [entity, hidden, gone])
+    doc.getMap('map').set('pin:' + C.newId(), { type: 'Point', entityId, coordinates: [0.12345, 0.4] });
+  const region = { x0: 0.1, x1: 0.15, y0: 0, y1: 1 };
+  for (const change of [{ x0: -1 }, { x1: 0.149 }, { y1: 1.1 }, { y0: 0.99 }, { y1: -1 }, { x1: NaN }])
+    await expect(view('view_map', { map, region: { ...region, ...change } })).rejects.toThrow();
+  expect(await view('view_map', { map, region })).toEqual({ text: expect.stringContaining('Coast, 1×1 px sent'), images: [pixel] });
+  expect(requests).toEqual([{ kind: 'map', hash, region, pins: [{ x: 0.12345, y: 0.4, name: 'Velk' }, { x: 0.12345, y: 0.4 }] }]);
+  await world.close();
+});
+
+it('selects public images, gallery indices and the image at the campaign date', async () => {
+  const { world, entity, hidden, person, requests, view, images } = await vision();
+  const read = (args = {}) => view('view_image', { entity, ...args });
+  await expect(read()).rejects.toThrow('public image field');
+  const doc = await world.entity(entity);
+  const add = (label: string, many = false, gmOnly = false) =>
+    C.addField(world.index, person.id, { label, kind: 'image', gmOnly, options: { many } }).id;
+  C.setField(world.index, doc, add('Secret', false, true), other);
+  const portrait = add('Portrait');
+  await expect(read()).rejects.toThrow('No image');
+  C.setField(world.index, doc, add('Album', true), [hash, other]);
+  await expect(read({ field: 'Secret' })).rejects.toThrow('public image field');
+  await expect(read({ entity: hidden })).rejects.toThrow('no entity');
+  await expect(read({ field: 'Portrait' })).rejects.toThrow('No image');
+  await expect(read({ index: 2 })).rejects.toThrow('2 image');
+  await read();
+  await read({ field: 'Album', index: 1 });
+  const date = { day: 10, precision: 'day' as const, circa: false };
+  C.setField(world.index, doc, portrait, { timeline: [{ to: date, value: hash }, { from: date, value: other }] });
+  await read();
+  C.setCampaignDate(world.index, { ...date, day: 5 });
+  await read();
+  expect(requests).toEqual([hash, other, other, hash].map(hash => ({ kind: 'image', hash })));
+  images.render = async () => { throw new Error("This image isn't available on this computer."); };
+  await expect(read()).rejects.toThrow("This image isn't available on this computer.");
+  await world.close();
+});
+
+it('renders the GM battle map with its grid and labelled tokens only with vision', async () => {
+  const { world, images, requests } = await vision();
+  const grid = { kind: 'square' as const, x: 1, y: 2, size: 20, feet: 5 };
+  const token = { x: 20, y: 40, cells: 2, label: 'Bear', color: '#222222' };
+  await world.saveBattleMap({ id: 'm', name: 'Den', tags: [], image: hash, grid, tokens: [{ ...token, id: 't' }] });
+  const access = { world, levels: async () => [], onCard() {} };
+  expect(tableTools(access).some(t => t.name === 'view_battlemap')).toBe(false);
+  const tool = tableTools({ ...access, images }).find(t => t.name === 'view_battlemap')!;
+  await expect(tool.run({ id: 'missing' })).rejects.toThrow('list_battlemaps');
+  expect(await tool.run({ id: 'm' })).toMatchObject({ images: [pixel] });
+  expect(requests).toEqual([{ kind: 'battlemap', hash, grid, tokens: [token] }]);
+  await world.close();
+});
+
+it('checks attachment numbers and applies reviewed images to refs and galleries', async () => {
+  const { world, person, entity, run } = await setup();
+  const portrait = C.addField(world.index, person.id, { label: 'Portrait', kind: 'image' }).id;
+  const album = C.addField(world.index, person.id, { label: 'Album', kind: 'image', options: { many: true } }).id;
+  const secret = C.addField(world.index, person.id, { label: 'Secret', kind: 'image', gmOnly: true }).id;
+  const input = { entity, field: 'Album', attachment: 1, note: 'Art' };
+  await expect(run('propose_image', input)).rejects.toThrow('No images attached');
+  const attachments = await Promise.all([1, 2].map(async n => ({ hash: await world.putAsset(Uint8Array.of(n), 'png'), name: String(n) })));
+  const tools = worldTools({ world, visible: () => true, attachments: () => attachments, propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
+  const propose = (args = {}) => tools.find(t => t.name === 'propose_image')!.run({ ...input, ...args });
+  for (const attachment of [0, 1.5, 3]) await expect(propose({ attachment })).rejects.toThrow('1 to 2');
+  await expect(propose({ field: 'Secret' })).rejects.toThrow('public image field');
+  await tools.find(t => t.name === 'propose_entity')!.run({ type: 'Person', markdown: '---\nname: Mira\n---\n' });
+  await propose({ entity: 'ref:e1', field: 'Portrait', attachment: 2 });
+  for (const attachment of [1, 2, 1]) await propose({ attachment });
+  const set = (await listChangeSets(world))[0]!;
+  const hashes = attachments.map(a => a.hash);
+  expect((await previewChangeSet(world, set))[1]).toMatchObject({
+    title: 'Set Portrait of Mira', diff: [{ op: '+', text: 'image ' + hashes[1]!.slice(0, 12) }],
+  });
+  const ids = set.ops.map(op => op.id);
+  const checked: (string | undefined)[] = [];
+  const results = await applyChangeSet(world, set, ids, (op, id) => {
+    if (op.kind === 'image') checked.push(id);
+    return true;
+  });
+  expect(results.map(r => r.status)).toEqual(ids.map(() => 'applied'));
+  const mira = results[0]!.message;
+  expect(checked).toEqual([mira, entity, entity, entity]);
+  expect(C.getFieldValues(await world.entity(mira))[portrait]).toBe(hashes[1]);
+  const op = { id: 'x', kind: 'image' as const, entityId: entity, field: album, hash };
+  expect(isOp({ ...op, hash: 'bad' })).toBe(false);
+  await expect(applyOp(world, op, new Map())).rejects.toThrow('Missing asset');
+  for (const field of [secret, person.fields[0]!.id])
+    await expect(applyOp(world, { ...op, field, hash: hashes[0]! }, new Map())).rejects.toThrow('public image field');
+  const doc = await world.entity(entity);
+  expect(C.getFieldValues(doc)[album]).toEqual(hashes);
+  const date = { day: 10, precision: 'day' as const, circa: false };
+  C.setCampaignDate(world.index, { ...date, day: 5 });
+  const future = { from: date, value: [hash] };
+  C.setField(world.index, doc, album, { timeline: [{ to: date, value: [hashes[0]] }, future] });
+  await applyOp(world, { ...op, hash: hashes[1]! }, new Map());
+  expect(C.getFieldValues(doc)[album]).toEqual({ timeline: [{ to: date, value: hashes }, future] });
+  await world.close();
+});
+
+it('gives vision guidance only with vision', () => {
+  const input = { world: 'Coast', canPropose: true };
+  expect(worldPrompt(input)).not.toContain('view_map');
+  expect(worldPrompt({ ...input, vision: true })).toMatch(/Images cost tokens.*view_map.*labelled grid.*region/);
+});
````

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/openai.test.ts test/world-tools.test.ts`
Expected: FAIL (the code under test does not exist yet).

- [ ] **Step 3: Implement**

Change `packages/ai/src/changes/engine.ts`:

````diff
--- a/packages/ai/src/changes/engine.ts
+++ b/packages/ai/src/changes/engine.ts
@@ -1,6 +1,7 @@
 import * as Y from 'yjs';
 import * as C from '@worldstack/core';
 import type { WorldStore } from '@worldstack/storage';
+import { imageEntry } from './image.js';
 import { lineDiff } from '../diff.js';
 import type { Op, OpPreview } from './ops.js';
 
@@ -10,7 +11,8 @@ function clone(doc: Y.Doc) {
   return copy;
 }
 const message = (e: unknown) => e instanceof Error ? e.message : String(e);
-type Store = Pick<WorldStore, 'index' | 'createEntity' | 'entity' | 'trashEntity' | 'restoreEntity' | 'listTrash'>;
+type Store = Pick<WorldStore, 'index' | 'createEntity' | 'entity' | 'trashEntity' | 'restoreEntity' | 'listTrash'>
+  & Partial<Pick<WorldStore, 'readAsset'>>;
 
 function resolve(id: string, refs: Map<string, string>) {
   if (!id.startsWith('ref:')) return id;
@@ -29,6 +31,12 @@ function changeType(index: Y.Doc, op: Extract<Op, { kind: 'type_change' }>) {
   for (const field of op.add ?? []) C.addField(index, op.typeId, field);
 }
 
+function imageField(index: Y.Doc, typeId: string, fieldId: string) {
+  const field = C.getType(index, typeId)?.fields.find(f => f.id === fieldId);
+  if (!field || field.gmOnly || field.kind !== 'image') throw new Error('No such public image field');
+  return field;
+}
+
 type PinRows = Partial<Record<'add' | 'move' | 'remove', number[]>>;
 
 async function changePins(store: Store, op: Extract<Op, { kind: 'pins' }>, refs: Map<string, string>,
@@ -150,6 +158,21 @@ export async function execute(store: Store, op: Op, refs: Map<string, string>):
     if (typeof name === 'string' && name.trim() && name !== base.front.name) C.renameEntity(index, doc, name.trim());
     return problems;
   }
+  if (op.kind === 'image') {
+    if (!/^[a-f0-9]{64}$/.test(op.hash)) throw new Error('Invalid image hash');
+    await store.readAsset?.(op.hash); // Drafts have no asset store.
+    const field = imageField(index, entry.typeId, op.field);
+    const current = C.getFieldValues(doc)[field.id];
+    const append = (value: unknown) => field.options.many
+      ? [...new Set([...(Array.isArray(value) ? value : []), op.hash])] : op.hash;
+    if (C.isTimeline(current)) {
+      const i = imageEntry(index, current.timeline);
+      if (i < 0) throw new Error('No value at this date');
+      const timeline = current.timeline.map((e, j) => i === j ? { ...e, value: append(e.value) } : e);
+      C.setField(index, doc, field.id, { timeline });
+    } else C.setField(index, doc, field.id, append(current));
+    return [];
+  }
   if (op.kind === 'fields') {
     const keys = C.fieldKeys(C.getType(index, entry.typeId)).pub;
     const problems: string[] = [];
@@ -249,7 +272,10 @@ export async function draft(world: WorldStore) {
         else {
           if (!entry) throw new Error('the entity no longer exists or is in the trash');
           if (op.kind === 'trash') title = `Trash ${entry.name}`;
-          else if (op.kind === 'rename') title = `Rename ${entry.name} to ${op.name}`;
+          else if (op.kind === 'image') {
+            const field = imageField(index, entry.typeId, op.field);
+            title = `Set ${field.label} of ${entry.name}`;
+          } else if (op.kind === 'rename') title = `Rename ${entry.name} to ${op.name}`;
           else {
             title = `Edit ${entry.name}${op.kind === 'edit' ? '' : ' ' + op.kind}`;
             file = op.entityId;
@@ -260,6 +286,7 @@ export async function draft(world: WorldStore) {
       const problems = await execute(store, op, refs);
       if (op.kind === 'type') after = [`type: ${op.def.name}`, fieldList(op.def)].filter(Boolean).join('\n');
       else if (op.kind === 'type_change') after = fieldList(C.getType(index, op.typeId)!);
+      else if (op.kind === 'image') after = 'image ' + op.hash.slice(0, 12);
       else if (file) after = problems.length && op.kind === 'entity' ? '' : await markdown(file);
       else after = title;
       return { title, stale: (op.kind === 'edit' && before !== op.base) || problems.some(p => p.includes('no such field')), problems, diff: lineDiff(before, after) };
````

Create `packages/ai/src/changes/image.ts`:

````ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

/** Use the campaign date when available, otherwise the latest dated entry. */
export function imageEntry(index: WorldStore['index'], entries: C.TimelineEntry[]) {
  const day = C.campaignDate(index)?.day;
  const resolve = C.resolver(index);
  if (day !== undefined) return C.visibleEntryIndex(entries, day, resolve);
  return entries.reduce((best, entry, i) =>
    best < 0 || C.startOf(entry, resolve) >= C.startOf(entries[best]!, resolve) ? i : best, -1);
}
````

Change `packages/ai/src/changes/ops.ts`:

````diff
--- a/packages/ai/src/changes/ops.ts
+++ b/packages/ai/src/changes/ops.ts
@@ -9,6 +9,7 @@ export type Op = { id: string } & (
   | { kind: 'entity'; ref: string; typeId: string; proposed: string }
   | { kind: 'type'; def: C.NewTypeDef }
   | { kind: 'fields'; entityId: string; set: Record<string, unknown | null> }
+  | { kind: 'image'; entityId: string; field: string; hash: string }
   | { kind: 'page'; entityId: string; mode: 'append' | 'replace'; markdown: string }
   | { kind: 'rename'; entityId: string; name: string }
   | { kind: 'pins'; mapId: string; add?: { pin: string; entity: string; x: number; y: number }[];
@@ -52,6 +53,7 @@ export function isOp(v: unknown): v is Op {
     case 'type': return obj(v.def) && str(v.def.name, 1000) && !!v.def.name.trim()
       && str(v.def.icon, 1000) && str(v.def.color, 1000) && fields(v.def.fields);
     case 'fields': return key(v.entityId) && obj(v.set) && Object.keys(v.set).length > 0 && value(v.set);
+    case 'image': return key(v.entityId) && key(v.field) && typeof v.hash === 'string' && /^[a-f0-9]{64}$/.test(v.hash);
     case 'page': return key(v.entityId) && (v.mode === 'append' || v.mode === 'replace') && str(v.markdown);
     case 'rename': return key(v.entityId) && str(v.name, 1000) && !!v.name.trim();
     case 'pins': return key(v.mapId)
````

Change `packages/ai/src/openai.ts`:

````diff
--- a/packages/ai/src/openai.ts
+++ b/packages/ai/src/openai.ts
@@ -10,7 +10,8 @@ export const openai: Adapter = {
   body(req) {
     const messages: unknown[] = [{ role: 'system', content: req.system }];
     for (const m of req.messages) {
-      const text = m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
+      // A user turn's text parts are separate blocks (the message, notes for omitted images).
+      const text = m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(m.role === 'user' ? '\n\n' : '');
       if (m.role === 'assistant') {
         const calls = m.parts.flatMap((p) => (p.type === 'tool_call' ? [p] : []));
         messages.push({
````

Change `packages/ai/src/prompts.ts`:

````diff
--- a/packages/ai/src/prompts.ts
+++ b/packages/ai/src/prompts.ts
@@ -8,6 +8,7 @@ export interface WorldPromptInput {
   /** Extra context sections (8b and 8c add rules and party). */
   extra?: string[];
   canPropose: boolean;
+  vision?: boolean;
 }
 
 export function worldPrompt(i: WorldPromptInput): string {
@@ -20,6 +21,7 @@ export function worldPrompt(i: WorldPromptInput): string {
       ? 'You cannot change the world directly. Group related changes in one answer so the GM can review them as one change set. Prefer propose_fields and propose_page to full-file edits with propose_edit. Use propose_entity or propose_type for new entities or types. Never claim a change was made. It is only proposed until the GM accepts it. Propose only what the user asked for.'
       : 'You cannot propose changes in this world; answer and suggest only.',
     i.canPropose ? 'Use read_map before proposing pins with propose_pins. Measure x and y as fractions of image width and height from the top left, and remember that pins are visible to players in a synced world.' : '',
+    i.vision ? 'Images cost tokens. Look only when it helps. When a map has an image, use view_map before placing pins. Read x and y from the labelled grid and use region to zoom into dense areas.' : '',
     'Be specific and surprising. Prefer concrete names, motives, sensory details and consequences tied to this world over generic fantasy. Avoid stock names and clichés.',
     ...(i.extra ?? []),
     // Volatile lines last, so the stable part of the prompt can be cached.
````

Change `packages/ai/src/table/tools.ts`:

````diff
--- a/packages/ai/src/table/tools.ts
+++ b/packages/ai/src/table/tools.ts
@@ -2,7 +2,7 @@
 import type { Db } from '@worldstack/storage';
 import type { WorldStore } from '@worldstack/storage';
 import { arg, schema, str } from '../args.js';
-import type { Tool } from '../types.js';
+import type { ImagePort, Tool } from '../types.js';
 import { checkEncounterCard, checkNpcCard, type EncounterCard, type NpcCard } from './cards.js';
 import { rateEncounter, type MonsterGroup } from './encounter.js';
 import { recordGenerated, type Generated } from './history.js';
@@ -11,6 +11,7 @@ import type { Seeds } from './seeds.js';
 export type Card = ({ kind: 'npc' } & NpcCard) | ({ kind: 'encounter' } & EncounterCard);
 export interface TableAccess {
   world: WorldStore;
+  images?: ImagePort;
   /** The rules database from 8b, when downloaded. */
   rules?: Db;
   levels(): Promise<number[]>;
@@ -39,7 +40,7 @@ export function tableTools(a: TableAccess): Tool[] {
   }
   const rate = async (list: { id: string; count: number }[]) => rateEncounter(await a.levels(), await groups(list));
 
-  return [
+  const tools: Tool[] = [
     {
       name: 'rate_encounter',
       description: "Encounter difficulty for the GM's party by the SRD 5.2 XP budget: total XP, the low/moderate/high budgets, the difficulty band and warnings. Use it to tune an encounter before showing it.",
@@ -94,6 +95,21 @@ export function tableTools(a: TableAccess): Tool[] {
       },
     },
   ];
+  const { images } = a;
+  if (images) tools.push({
+    name: 'view_battlemap',
+    description: 'View a GM battle map with its grid and tokens.',
+    schema: schema({ id: str('Battle map id from list_battlemaps') }, ['id']),
+    async run(input, signal) {
+      const id = arg<string>(input, 'id', 'string');
+      const map = (await a.world.listBattleMaps()).find(m => m.id === id);
+      if (!map) throw new Error('No battle map with that id. Use list_battlemaps.');
+      const tokens = map.tokens.map(({ x, y, cells, label, color }) => ({ x, y, cells, label, color }));
+      const { image, width, height } = await images.render({ kind: 'battlemap', hash: map.image, grid: map.grid, tokens }, signal);
+      return { text: `${map.name}, ${width}×${height} px sent`, images: [image] };
+    },
+  });
+  return tools;
 }
 
 export function tablePrompt(levels: number[]): string {
````

Change `packages/ai/src/types.ts`:

````diff
--- a/packages/ai/src/types.ts
+++ b/packages/ai/src/types.ts
@@ -1,4 +1,5 @@
 // packages/ai/src/types.ts
+import type { BattleGrid } from '@worldstack/core';
 import type { Db } from '@worldstack/storage';
 
 export type ProviderKind = 'anthropic' | 'openai';
@@ -7,6 +8,15 @@ export type TaskClass = 'creative' | 'precise';
 export type ImagePart = { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string /* base64, no data: prefix */ };
 export type ToolOutput = { text: string; images: ImagePart[] };
 
+export type RenderRequest =
+  | { kind: 'map'; hash: string; pins: { x: number; y: number; name?: string }[]; region?: { x0: number; y0: number; x1: number; y1: number } }
+  | { kind: 'image'; hash: string }
+  | { kind: 'battlemap'; hash: string; grid: BattleGrid | null; tokens: { x: number; y: number; cells: number; label: string; color: string }[] };
+export type Rendered = { image: ImagePart; width: number; height: number };
+export interface ImagePort {
+  render(req: RenderRequest, signal?: AbortSignal): Promise<Rendered>;
+}
+
 export type Part =
   | ImagePart
   | { type: 'text'; text: string }
````

Change `packages/ai/src/world-tools.ts`:

````diff
--- a/packages/ai/src/world-tools.ts
+++ b/packages/ai/src/world-tools.ts
@@ -6,10 +6,13 @@ import { imageSize } from './image-size.js';
 import { draft } from './changes/engine.js';
 import { isOp } from './changes/ops.js';
 import type { ChangeSet, changeSetWriter } from './changes/sets.js';
-import type { Tool } from './types.js';
+import { imageEntry } from './changes/image.js';
+import type { ImagePort, Tool } from './types.js';
 
 export interface WorldAccess {
   world: WorldStore;
+  images?: ImagePort;
+  attachments?: () => { hash: string; name: string }[];
   /** Same filter as the navigator: hides entries outside the viewing date for restricted users. */
   visible(entry: C.IndexEntry): boolean;
   /** Present only when the user can edit the world. */
@@ -23,7 +26,7 @@ const fieldDefs = { type: 'array', items: schema({ label: str('Field label'), ki
 const json = (v: unknown) => JSON.stringify(v);
 
 export function worldTools(a: WorldAccess): Tool[] {
-  const { world } = a;
+  const { world, images } = a;
   const index = world.index;
   const typeName = (id: string) => C.getType(index, id)?.name ?? id;
   const visibleEntry = (id: string) => {
@@ -238,6 +241,66 @@ export function worldTools(a: WorldAccess): Tool[] {
       },
     },
   ];
+  const field = str('Public image field label');
+  if (images) tools.push(
+    {
+      name: 'view_map',
+      description: 'View a map with a labelled grid and pins. Zoom with fractional bounds from the top left.',
+      schema: schema({ map, region: schema({
+        x0: num('Left'), y0: num('Top'), x1: num('Right'), y1: num('Bottom'),
+      }, ['x0', 'y0', 'x1', 'y1']) }, ['map']),
+      async run(input, signal) {
+        const { id, name } = visibleMap(input);
+        const bounds = arg(input, 'region', 'object', true);
+        let region;
+        if (bounds) {
+          const value = (key: string) => arg<number>(bounds, key, 'number');
+          const x0 = value('x0'), y0 = value('y0'), x1 = value('x1'), y1 = value('y1');
+          if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || Math.min(x1 - x0, y1 - y0) < 0.05 - Number.EPSILON)
+            throw new Error('Region must be within 0 to 1 and at least 0.05 wide and tall.');
+          region = { x0, y0, x1, y1 };
+        }
+        const { hash, pins } = await world.withEntity(id, doc => {
+          const base = doc.getMap('map').get('base');
+          if (!C.isMapBase(base)) throw new Error('This map has no image. Use read_map for its pins.');
+          const pins = C.mapPins(doc).flatMap(([, { entityId, coordinates: [x, y] }]) => {
+            const e = C.getEntry(index, entityId);
+            return e ? [{ x, y, ...(a.visible(e) && { name: e.name }) }] : [];
+          });
+          return { hash: base.hash, pins };
+        });
+        const { image, width, height } = await images.render({ kind: 'map', hash, pins, ...(region && { region }) }, signal);
+        const text = `${name}, ${width}×${height} px sent; grid lines every 0.1 (labelled) and 0.05 of the full map; red dots are pins`;
+        return { text: text + (region ? `; region ${json(region)}` : ''), images: [image] };
+      },
+    },
+    {
+      name: 'view_image',
+      description: 'View an entity image. Defaults to the first public image field with a value.',
+      schema: schema({ entity: str('Entity id'), field, index: num('Gallery index, starting at 0') }, ['entity']),
+      async run(input, signal) {
+        const entry = visibleEntry(entityId(input));
+        const label = arg<string>(input, 'field', 'string', true);
+        const i = arg<number>(input, 'index', 'number', true) ?? 0;
+        const fields = [...C.fieldKeys(C.getType(index, entry.typeId)).pub].filter(([key, f]) =>
+          f.kind === 'image' && (!label || key === label));
+        if (!fields.length) throw new Error('No such public image field. Use list_types.');
+        const values = await world.withEntity(entry.id, C.getFieldValues);
+        for (const [key, f] of fields) {
+          const raw = values[f.id];
+          const value = C.isTimeline(raw) ? raw.timeline[imageEntry(index, raw.timeline)]?.value : raw;
+          const hashes = f.options.many && Array.isArray(value) ? value : [value];
+          const gallery = hashes.filter((v): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v));
+          if (!gallery.length) continue;
+          const hash = gallery[i];
+          if (!hash) throw new Error(`${key} has ${gallery.length} image(s). Use an index from 0 to ${gallery.length - 1}.`);
+          const { image, width, height } = await images.render({ kind: 'image', hash }, signal);
+          return { text: `${entry.name}, ${key}, ${width}×${height} px sent`, images: [image] };
+        }
+        throw new Error('No image in the selected field(s).');
+      },
+    },
+  );
   if (!a.propose) return tools;
   // Trashed names can be spoilers, and only editors can restore.
   tools.push(
@@ -251,6 +314,29 @@ export function worldTools(a: WorldAccess): Tool[] {
     },
   );
   tools.push(
+    {
+      name: 'propose_image',
+      description: 'Propose setting an image field or appending to a gallery using a user attachment.',
+      schema: schema({ entity, field, attachment: num('Image number in this conversation, oldest first, starting at 1'), note },
+        ['entity', 'field', 'attachment']),
+      async run(input) {
+        const attachments = a.attachments?.() ?? [];
+        if (!attachments.length) throw new Error('No images attached in this conversation.');
+        const n = arg<number>(input, 'attachment', 'number');
+        const attachment = attachments[n - 1];
+        if (!attachment) throw new Error(`Choose an attachment from 1 to ${attachments.length}.`);
+        return propose(input, [input], (_, copy) => {
+          const id = entityId(input);
+          const { typeId } = target(copy, id);
+          const label = arg<string>(input, 'field', 'string');
+          const f = C.fieldKeys(C.getType(copy.index, typeId)).pub.get(label);
+          if (f?.kind !== 'image') throw new Error('No such public image field');
+          if (!C.getType(index, typeId)?.fields.some(existing => existing.id === f.id))
+            throw new Error('Apply the proposed field before adding an image.');
+          return { kind: 'image', entityId: id, field: f.id, hash: attachment.hash };
+        });
+      },
+    },
     {
       name: 'propose_edit',
       description: 'Propose a change to one entity. Send the COMPLETE revised file in the read_entity format (read it first). Only your differences are proposed; the GM accepts or rejects. You cannot change the world directly.',
````

- [ ] **Step 4: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 12 files, 87 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add packages/ai/src/changes/engine.ts packages/ai/src/changes/image.ts packages/ai/src/changes/ops.ts packages/ai/src/openai.ts packages/ai/src/prompts.ts packages/ai/src/table/tools.ts packages/ai/src/types.ts packages/ai/src/world-tools.ts packages/ai/test/openai.test.ts packages/ai/test/world-tools.test.ts
git commit -m "feat(ai): view tools, image proposals and vision prompt (plan 8d phase 4)

Written by Codex from the Plan 8d design; reviewed. A user turn's text blocks
are separated by a blank line in the OpenAI body.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Image rendering, attachments, thumbnails and the vision switch

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`
- Modify: `packages/ui/src/assistant.tsx`
- Modify: `packages/ui/src/style.css`
- Modify: `packages/ui/src/table.tsx`
- Create: `packages/ui/src/vision.ts`

`vision.ts`:
- Decodes with `createImageBitmap` (animated GIFs give their first frame) and draws on an `OffscreenCanvas`.
- Scales so the long edge is at most 1568 px.
- Encodes JPEG at quality 0.85, or PNG when the image has transparency, refusing anything over 5 MB.
- `render` retries once at half size.

The chat box takes images from the attach button, paste or drop: at most 4 per message, within the 20-image budget, with refusals shown under the box. The fake provider in the e2e now records request bodies, and a reply starting with `THROW:` makes the request fail.

- [ ] **Step 1: Implement**

Change `packages/ui/src/assistant.tsx`:

````diff
--- a/packages/ui/src/assistant.tsx
+++ b/packages/ui/src/assistant.tsx
@@ -1,25 +1,37 @@
 // packages/ui/src/assistant.tsx
-import { useEffect, useRef, useState } from 'react';
+import { useEffect, useMemo, useRef, useState } from 'react';
 import * as C from '@worldstack/core';
 import {
-  applyChangeSet, changeSetWriter, createRequest, dropChangeSet, handleMcp, listChangeSets, loadSettings, previewChangeSet, providerChat,
+  applyChangeSet, changeSetWriter, countImages, createRequest, MAX_IMAGES, dropChangeSet, handleMcp, listChangeSets, loadSettings, previewChangeSet, providerChat,
   recentGenerated, remainingOps, runAgent, saveChangeSet, setPinPosition, storeSettings, worldPrompt, worldTools, type Card, type ChangeSet, type Extension,
-  type Message, type Op, type OpPreview, type OpResult, type ProviderKind, type ProviderStatus, type Tool,
+  type ImagePart, type ImagePort, type Message, type Op, type OpPreview, type OpResult, type ProviderKind, type ProviderStatus, type Tool,
 } from '@worldstack/ai';
 import { Icon } from './icon.js';
 import { ChatMarkdown } from './markdown.js';
 import { PinPreview } from './pin-preview.js';
+import { attachment, imagePort, shrink } from './vision.js';
 import type { Context } from './workspace.js';
 import { RulesSettings } from './rules.js';
 import { CardView, PartySettings, seedsFor, useTable } from './table.js';
 
-type Line = { kind: 'user' | 'assistant' | 'tool' | 'note'; text: string } | { kind: 'card'; card: Card; request: string; text: string };
+type Line = { kind: 'user' | 'assistant' | 'tool' | 'note'; text: string; images?: string[] } | { kind: 'card'; card: Card; request: string; text: string };
+type Pending = { file: File; part: ImagePart; name: string };
+const dataUrl = (p: ImagePart) => `data:${p.mediaType};base64,${p.data}`;
+const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
 
-export function toolsFor(ctx: Context, author: string, onProposal?: () => void): Tool[] {
+// Remembered per provider and model; switched off automatically when the provider rejects images.
+const visionKey = (kind: ProviderKind, model: string) => `ai.vision.${kind}.${model}`;
+export const canSee = (kind: ProviderKind, model: string) => localStorage.getItem(visionKey(kind, model)) !== 'false';
+const setSee = (kind: ProviderKind, model: string, on: boolean) => localStorage.setItem(visionKey(kind, model), String(on));
+
+export function toolsFor(ctx: Context, author: string, onProposal?: () => void,
+  extra: { images?: ImagePort | undefined; attachments?: () => { hash: string; name: string }[] } = {}): Tool[] {
   const ids = new Set(ctx.entries.map((e) => e.id));
   return worldTools({
     world: ctx.world,
     visible: (e) => ids.has(e.id),
+    ...(extra.images && { images: extra.images }),
+    ...(extra.attachments && { attachments: extra.attachments }),
     // One writer per call of toolsFor: everything proposed during one answer lands in one change set.
     ...(ctx.can() && { propose: { author, writer: changeSetWriter(ctx.world, author, onProposal) } }),
   });
@@ -44,6 +56,32 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
   const [history, setHistory] = useState<Message[]>([]);
   const [busy, setBusy] = useState<AbortController>();
   const [source, setSource] = useState<string>();
+  const [zoom, setZoom] = useState<string>();
+  const [pending, setPending] = useState<Pending[]>([]);
+  const [refused, setRefused] = useState('');
+  // Originals of images sent in this conversation, stored as assets so propose_image can use them.
+  const attached = useRef<{ hash: string; name: string }[]>([]);
+  const port = useMemo(() => imagePort(world), [world]);
+  function attach(files: File[]) {
+    if (!files.length) return;
+    setRefused('');
+    run(async () => {
+      const added: Pending[] = [];
+      try {
+        for (const file of files) {
+          if (pending.length + added.length >= 4) throw new Error('At most 4 images per message.');
+          if (countImages(history) + pending.length + added.length >= MAX_IMAGES)
+            throw new Error(`This conversation already has ${MAX_IMAGES} images. Start a new conversation to add more.`);
+          const { name, ...part } = await attachment(file);
+          added.push({ file, part, name });
+        }
+      } catch (e) {
+        setRefused(e instanceof Error ? e.message : String(e));
+      } finally {
+        if (added.length) setPending((was) => [...was, ...added]);
+      }
+    });
+  }
   const lastRequest = useRef('');
   const table = useTable(ctx, (card) => setLines((l) => [...l, { kind: 'card', card, request: lastRequest.current, text: '' }]));
   const all: Extension = { tools: [...(extend?.tools ?? []), ...table.tools], prompt: [...(extend?.prompt ?? []), ...table.prompt] };
@@ -63,12 +101,17 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
   }, [ai, world]);
 
   function send(text: string, mode: 'ask' | 'create' = 'ask') {
-    if (!ai || !status || busy || !text.trim()) return;
+    const images = pending;
+    if (!ai || !status || busy || (!text.trim() && !images.length)) return;
     const settings = loadSettings(status.kind);
     const abort = new AbortController();
     setBusy(abort);
+    setPending([]);
+    setRefused('');
     const task = mode === 'create' ? 'creative' : 'precise';
-    setLines((l) => [...l, { kind: 'user', text }, { kind: 'assistant', text: '' }]);
+    const model = settings[task];
+    const vision = canSee(status.kind, model);
+    setLines((l) => [...l, { kind: 'user', text, images: images.map((p) => dataUrl(p.part)) }, { kind: 'assistant', text: '' }]);
     const append = (t: string) => setLines((l) => {
       const last = l[l.length - 1]!;
       return last.kind === 'assistant' ? [...l.slice(0, -1), { ...last, text: last.text + t }] : [...l, { kind: 'assistant', text: t }];
@@ -79,23 +122,39 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
         lastRequest.current = text;
         // Create mode adds code-drawn seeds and recent results to the user turn, so the system prompt stays cacheable.
         const content = mode === 'create' ? createRequest(text, seedsFor(ctx), await recentGenerated(world)) : text;
-        const messages: Message[] = [...history, { role: 'user', parts: [{ type: 'text', text: content }] }];
+        if (ctx.can())
+          for (const p of images)
+            attached.current.push({ hash: await world.putAsset(new Uint8Array(await p.file.arrayBuffer()), EXTENSIONS[p.file.type] ?? 'png'), name: p.name });
+        const messages: Message[] = [...history, { role: 'user', parts: [{ type: 'text', text: content }, ...images.map((p) => p.part)] }];
+        const tools = [...toolsFor(ctx, 'chat', refresh, { images: port, attachments: () => attached.current }), ...all.tools];
         const result = await runAgent({
           chat: providerChat(ai, status.kind),
           system: worldPrompt({
             world: meta.name,
             ...(ctx.now && { date: C.mirrorContext(world.index).dateText(ctx.now) }),
             canPropose: ctx.can(),
+            vision,
             extra: all.prompt,
           }),
-          tools: [...toolsFor(ctx, 'chat', refresh), ...all.tools],
+          // A model that cannot see images does not get the view tools.
+          tools: vision ? tools : tools.filter((t) => !t.name.startsWith('view_')),
           messages,
-          model: settings[task],
+          model,
+          vision,
+          shrink,
+          onVisionRejected: () => {
+            setSee(status.kind, model, false);
+            setLines((l) => [...l, { kind: 'note', text: "This model can't read images, so it got a text note instead. If that's wrong, switch Can see images back on in Assistant settings." }]);
+          },
           task,
           maxTokens: settings.maxTokens,
           signal: abort.signal,
           onText: append,
-          onTool: (call, r) => setLines((l) => [...l, { kind: 'tool', text: (r.isError ? '⚠ ' : '') + describe(call.name, call.input) }, { kind: 'assistant', text: '' }]),
+          onTool: (call, r) => setLines((l) => [
+            ...l,
+            { kind: 'tool', text: (r.isError ? '⚠ ' : '') + describe(call.name, call.input), images: r.images?.map(dataUrl) ?? [] },
+            { kind: 'assistant', text: '' },
+          ]),
         });
         setHistory(result.messages);
         const why = { length: 'The answer was cut off at the output limit.', refusal: 'The model declined this request.', steps: 'Stopped after too many steps. Ask again more narrowly.', end: '' }[result.stop];
@@ -117,7 +176,7 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
           </button>
         ))}
         <span className="space" />
-        <button title="New conversation" disabled={!!busy} onClick={() => { setLines([]); setHistory([]); }}>New</button>
+        <button title="New conversation" disabled={!!busy} onClick={() => { setLines([]); setHistory([]); setPending([]); attached.current = []; }}>New</button>
         <button title="Close assistant" onClick={close}><Icon name="close" /></button>
       </div>
       {tab === 'Chat' ? (
@@ -139,14 +198,34 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
                   />
                 ) : (
                   l.kind === 'assistant' || l.kind === 'user' ? (
-                    <div key={i} className={l.kind}><ChatMarkdown ctx={ctx} text={l.text} openRule={openRule} /></div>
+                    <div key={i} className={l.kind}>
+                      {l.text && <ChatMarkdown ctx={ctx} text={l.text} openRule={openRule} />}
+                      <Thumbs urls={l.images} open={setZoom} />
+                    </div>
                   ) : (
-                    <p key={i} className={l.kind}>{l.text}</p>
+                    <p key={i} className={l.kind}>{l.text}<Thumbs urls={l.images} open={setZoom} /></p>
                   )
                 ),
               )}
             </div>
-            <form onSubmit={(e) => {
+            {(pending.length > 0 || refused) && (
+              <div className="attachments">
+                {pending.map((p, i) => (
+                  <span key={i} className="thumb">
+                    <img src={dataUrl(p.part)} alt={p.name} />
+                    <button type="button" title={'Remove ' + p.name} onClick={() => setPending((was) => was.filter((x) => x !== p))}><Icon name="close" /></button>
+                  </span>
+                ))}
+                {refused && <p role="alert">{refused}</p>}
+              </div>
+            )}
+            <form
+              onDragOver={(e) => e.preventDefault()}
+              onDrop={(e) => {
+                e.preventDefault();
+                attach([...e.dataTransfer.files]);
+              }}
+              onSubmit={(e) => {
               e.preventDefault();
               const create = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'create';
               const box = e.currentTarget.elements.namedItem('ask') as HTMLTextAreaElement;
@@ -158,6 +237,12 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
                 name="ask"
                 aria-label="Ask the assistant"
                 placeholder="Ask about your world…"
+                onPaste={(e) => {
+                  const files = [...e.clipboardData.files];
+                  if (!files.length) return;
+                  e.preventDefault();
+                  attach(files);
+                }}
                 onKeyDown={(e) => {
                   if (e.key === 'Enter' && !e.shiftKey) {
                     e.preventDefault();
@@ -166,6 +251,19 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
                   }
                 }}
               />
+              <label className="attach" title="Attach images">
+                <Icon name="plus" />
+                <input
+                  type="file"
+                  multiple
+                  accept="image/png,image/jpeg,image/webp,image/gif"
+                  aria-label="Attach images"
+                  onChange={(e) => {
+                    attach([...(e.target.files ?? [])]);
+                    e.target.value = '';
+                  }}
+                />
+              </label>
               {busy ? (
                 <button type="button" onClick={() => busy.abort()}>Stop</button>
               ) : (
@@ -180,6 +278,12 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
       ) : (
         <Proposals ctx={ctx} proposals={proposals} refresh={refresh} />
       )}
+      {zoom && (
+        <div className="source" role="dialog" aria-label="Image">
+          <button title="Close image" onClick={() => setZoom(undefined)}><Icon name="close" /></button>
+          <img src={zoom} alt="" />
+        </div>
+      )}
       {source && (
         <div className="source" role="dialog" aria-label="Rules source">
           <button title="Close source" onClick={() => setSource(undefined)}><Icon name="close" /></button>
@@ -190,6 +294,18 @@ export function Assistant({ ctx, close, extend, focusRef, placed }: {
   );
 }
 
+/** Images sent to or seen by the model; click to open larger. */
+function Thumbs({ urls, open }: { urls?: string[] | undefined; open: (url: string) => void }) {
+  if (!urls?.length) return null;
+  return (
+    <span className="thumbs">
+      {urls.map((url, i) => (
+        <button key={i} type="button" title="Show the image" onClick={() => open(url)}><img src={url} alt="" /></button>
+      ))}
+    </span>
+  );
+}
+
 type Done = OpResult & { title: string };
 function Results({ items }: { items: Done[] }) {
   return (
@@ -227,7 +343,7 @@ function Proposals({ ctx, proposals, refresh }: { ctx: Context; proposals: Chang
 const NOUNS: Record<Op['kind'], [string, string]> = {
   edit: ['edit', 'edits'], entity: ['new entity', 'new entities'], type: ['new type', 'new types'], fields: ['field change', 'field changes'],
   page: ['page change', 'page changes'], rename: ['rename', 'renames'], trash: ['move to trash', 'moves to trash'],
-  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'], pins: ['pin', 'pins'],
+  restore: ['restore', 'restores'], type_change: ['type change', 'type changes'], pins: ['pin', 'pins'], image: ['image', 'images'],
 };
 function summary(ops: Op[]): string {
   const counts = new Map<Op['kind'], number>();
@@ -238,7 +354,7 @@ function summary(ops: Op[]): string {
 }
 /** Page and field edits need the entity's permission; anything that changes the index needs world edit rights. */
 function allowed(ctx: Context, op: Op, entityId?: string): boolean {
-  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' || op.kind === 'pins' ? ctx.can(entityId) : ctx.can();
+  return op.kind === 'edit' || op.kind === 'fields' || op.kind === 'page' || op.kind === 'pins' || op.kind === 'image' ? ctx.can(entityId) : ctx.can();
 }
 
 function ChangeSetCard({ ctx, set, refresh, finish }: { ctx: Context; set: ChangeSet; refresh: () => void; finish: (items: Done[]) => void }) {
@@ -334,6 +450,8 @@ export function AssistantSettings({ ctx }: { ctx: Context }) {
           const f = new FormData(e.currentTarget);
           const key = String(f.get('key') ?? '');
           storeSettings(kind, { creative: String(f.get('creative')), precise: String(f.get('precise')), maxTokens: Number(f.get('maxTokens')) });
+          setSee(kind, String(f.get('creative')), f.get('seeCreative') === 'on');
+          setSee(kind, String(f.get('precise')), f.get('seePrecise') === 'on');
           run(async () => {
             await ai.configure(kind, String(f.get('base')), key || undefined);
             setStatus(await ai.status());
@@ -355,7 +473,9 @@ export function AssistantSettings({ ctx }: { ctx: Context }) {
         </label>
         <small>Stored in your system keychain. Changing the provider or endpoint asks for the key again.</small>
         <label>Model for creative work <input name="creative" required defaultValue={settings.creative} /></label>
+        <label><input type="checkbox" name="seeCreative" defaultChecked={canSee(kind, settings.creative)} /> This model can see images</label>
         <label>Model for questions and rules <input name="precise" required defaultValue={settings.precise} /></label>
+        <label><input type="checkbox" name="seePrecise" defaultChecked={canSee(kind, settings.precise)} /> This model can see images</label>
         <label>Output limit (tokens) <input name="maxTokens" type="number" min={256} required defaultValue={settings.maxTokens} /></label>
         <button className="primary">Save assistant settings</button>
       </form>
@@ -423,7 +543,7 @@ export function useMcp(ctx: Context, extend?: Extension) {
     let cancelled = false;
     ctx.run(async () => {
       const s = await mcp.start(config.port, config.token, (body) =>
-        handleMcp(body, [...toolsFor(live.current, 'mcp'), ...(ext.current?.tools ?? [])], { name: 'WorldStack', version: '0.1.0' }));
+        handleMcp(body, [...toolsFor(live.current, 'mcp', undefined, { images: imagePort(live.current.world) }), ...(ext.current?.tools ?? [])], { name: 'WorldStack', version: '0.1.0' }));
       if (cancelled) await s();
       else stop = s;
     });
````

Change `packages/ui/src/style.css`:

````diff
--- a/packages/ui/src/style.css
+++ b/packages/ui/src/style.css
@@ -1632,3 +1632,16 @@ dialog[open]::backdrop {
 .pin-preview .pin:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
 .pin-preview .pin span { position: absolute; left: 14px; top: -5px; padding: 0 4px; border-radius: 3px; font-size: 11px; white-space: nowrap; background: var(--bg); pointer-events: none; }
 .pin-preview .pin.remove span { text-decoration: line-through; }
+/* Images in the assistant (plan 8d) */
+.assistant .thumbs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
+.assistant .thumbs button { padding: 0; border: 1px solid var(--border); border-radius: 4px; background: none; line-height: 0; }
+.assistant .thumbs img { width: 56px; height: 56px; object-fit: cover; border-radius: 3px; }
+.assistant .attachments { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
+.assistant .attachments .thumb { position: relative; line-height: 0; }
+.assistant .attachments .thumb img { width: 48px; height: 48px; object-fit: cover; border-radius: 4px; border: 1px solid var(--border); }
+.assistant .attachments .thumb button { position: absolute; top: -6px; right: -6px; padding: 1px; border-radius: 50%; line-height: 0; }
+.assistant .attachments p { margin: 0; font-size: 12px; color: #a3392f; }
+.assistant .attach { display: inline-flex; align-items: center; cursor: pointer; padding: 6px; border-radius: 6px; }
+.assistant .attach input { position: absolute; width: 1px; height: 1px; opacity: 0; }
+.assistant .attach:focus-within { outline: 2px solid var(--gold); }
+.assistant .source img { display: block; max-width: 100%; margin-top: 28px; }
````

Change `packages/ui/src/table.tsx`:

````diff
--- a/packages/ui/src/table.tsx
+++ b/packages/ui/src/table.tsx
@@ -6,6 +6,7 @@ import {
   type Card, type Extension, type PartyMember,
 } from '@worldstack/ai';
 import { rulesDb, rulesOn } from './rules.js';
+import { imagePort } from './vision.js';
 import type { Context } from './workspace.js';
 
 export function useTable(ctx: Context, onCard: (card: Card) => void): Extension {
@@ -25,7 +26,7 @@ export function useTable(ctx: Context, onCard: (card: Card) => void): Extension
       const rules = rulesOn() ? await rulesDb(ctx) : undefined;
       const levels = await partyLevels(ctx.world);
       setExt({
-        tools: tableTools({ world: ctx.world, ...(rules && { rules }), levels: () => partyLevels(ctx.world), onCard: (c) => onCard(c) }),
+        tools: tableTools({ world: ctx.world, ...(rules && { rules }), images: imagePort(ctx.world), levels: () => partyLevels(ctx.world), onCard: (c) => onCard(c) }),
         prompt: [tablePrompt(levels)],
       });
     });
````

Create `packages/ui/src/vision.ts`:

````ts
// packages/ui/src/vision.ts
import * as C from '@worldstack/core';
import type { ImagePart, ImagePort, RenderRequest, Rendered } from '@worldstack/ai';
import type { WorldStore } from '@worldstack/storage';

/** Anthropic's recommended long edge; larger images cost more and are scaled down by the provider anyway. */
export const MAX_EDGE = 1568;
const MAX_ENCODED = 5 * 1024 * 1024;
export const MAX_PASTE_BYTES = 16 * 1024 * 1024;
export const PASTE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function format(bytes: Uint8Array): string {
  const s = String.fromCharCode(...bytes.slice(0, 12));
  if (s.startsWith('\x89PNG')) return 'PNG';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'JPEG';
  if (s.startsWith('GIF8')) return 'GIF';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'WebP';
  if (s.includes('<svg') || s.startsWith('<?xml')) return 'SVG, which is not supported';
  return 'unknown format';
}
async function decode(bytes: Uint8Array): Promise<ImageBitmap> {
  try {
    // Animated GIFs decode to their first frame.
    return await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  } catch {
    throw new Error(`Could not read this image (${format(bytes)}).`);
  }
}
async function asset(world: WorldStore, hash: string): Promise<Uint8Array> {
  try {
    return await world.readAsset(hash);
  } catch {
    throw new Error("This image isn't available on this computer.");
  }
}
function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function transparent(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number): boolean {
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < data.length; i += 4 * 7) if (data[i]! < 255) return true;
  return false;
}
async function encode(canvas: OffscreenCanvas, alpha: boolean): Promise<ImagePart> {
  const mediaType = alpha ? 'image/png' : 'image/jpeg';
  const blob = await canvas.convertToBlob({ type: mediaType, quality: 0.85 });
  if (blob.size > MAX_ENCODED) throw new Error('The image is too large to send, even after scaling it down.');
  return { type: 'image', mediaType, data: base64(await blob.arrayBuffer()) };
}
function canvasFor(w: number, h: number, scale: number) {
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const canvas = new OffscreenCanvas(width, height);
  return { canvas, ctx: canvas.getContext('2d')!, width, height };
}
const fit = (w: number, h: number, extra = 1) => Math.min(1, MAX_EDGE / Math.max(w, h)) * extra;

function label(ctx: OffscreenCanvasRenderingContext2D, text: string, x: number, y: number) {
  ctx.lineWidth = Math.max(2, ctx.lineWidth);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#111';
  ctx.fillText(text, x, y);
}

/** The map with a labelled coordinate grid (full-map fractions) and its pins. */
function drawMap(img: ImageBitmap, req: Extract<RenderRequest, { kind: 'map' }>, extra: number) {
  const r = req.region ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  const sw = (r.x1 - r.x0) * img.width;
  const sh = (r.y1 - r.y0) * img.height;
  const { canvas, ctx, width, height } = canvasFor(sw, sh, fit(sw, sh, extra));
  ctx.drawImage(img, r.x0 * img.width, r.y0 * img.height, sw, sh, 0, 0, width, height);
  const px = (x: number) => ((x - r.x0) / (r.x1 - r.x0)) * width;
  const py = (y: number) => ((y - r.y0) / (r.y1 - r.y0)) * height;
  const font = Math.max(12, Math.round(Math.max(width, height) / 80));
  ctx.font = `600 ${font}px sans-serif`;
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 20; i++) {
    const v = i / 20;
    const major = i % 2 === 0;
    ctx.strokeStyle = major ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.2)';
    ctx.lineWidth = major ? 1.5 : 1;
    ctx.setLineDash(major ? [] : [4, 4]);
    if (v >= r.x0 && v <= r.x1) {
      ctx.beginPath();
      ctx.moveTo(px(v), 0);
      ctx.lineTo(px(v), height);
      ctx.stroke();
      if (major) label(ctx, v.toFixed(1), px(v) + 3, 2);
    }
    if (v >= r.y0 && v <= r.y1) {
      ctx.beginPath();
      ctx.moveTo(0, py(v));
      ctx.lineTo(width, py(v));
      ctx.stroke();
      if (major) label(ctx, v.toFixed(1), 2, py(v) + 2);
    }
  }
  ctx.setLineDash([]);
  ctx.textBaseline = 'middle';
  for (const pin of req.pins) {
    if (pin.x < r.x0 || pin.x > r.x1 || pin.y < r.y0 || pin.y > r.y1) continue;
    const [x, y] = [px(pin.x), py(pin.y)];
    ctx.beginPath();
    ctx.arc(x, y, font * 0.45, 0, Math.PI * 2);
    ctx.fillStyle = '#c0392b';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    if (pin.name) label(ctx, pin.name, x + font * 0.7, y);
  }
  return { canvas, width, height };
}

function drawBattle(img: ImageBitmap, req: Extract<RenderRequest, { kind: 'battlemap' }>, extra: number) {
  const s = fit(img.width, img.height, extra);
  const { canvas, ctx, width, height } = canvasFor(img.width, img.height, s);
  ctx.drawImage(img, 0, 0, width, height);
  ctx.scale(s, s);
  if (req.grid) {
    ctx.strokeStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 1 / s;
    ctx.stroke(new Path2D(C.gridPath(req.grid, img.width, img.height)));
  }
  const cell = req.grid?.size ?? 50;
  ctx.font = `600 ${Math.max(12 / s, cell * 0.3)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const t of req.tokens) {
    ctx.beginPath();
    ctx.arc(t.x, t.y, (t.cells * cell) / 2 - cell * 0.06, 0, Math.PI * 2);
    ctx.fillStyle = t.color;
    ctx.fill();
    ctx.lineWidth = 2 / s;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    label(ctx, t.label, t.x, t.y);
  }
  return { canvas, width, height };
}

async function draw(world: WorldStore, req: RenderRequest, extra: number, signal?: AbortSignal): Promise<Rendered> {
  const img = await decode(await asset(world, req.hash));
  signal?.throwIfAborted();
  try {
    if (req.kind === 'map') {
      const { canvas, width, height } = drawMap(img, req, extra);
      return { image: await encode(canvas, false), width, height };
    }
    if (req.kind === 'battlemap') {
      const { canvas, width, height } = drawBattle(img, req, extra);
      return { image: await encode(canvas, false), width, height };
    }
    const { canvas, ctx, width, height } = canvasFor(img.width, img.height, fit(img.width, img.height, extra));
    ctx.drawImage(img, 0, 0, width, height);
    return { image: await encode(canvas, transparent(ctx, width, height)), width, height };
  } finally {
    img.close();
  }
}

/** Draws what the assistant asked to see. A too-large result is retried once at half size. */
export function imagePort(world: WorldStore): ImagePort {
  return {
    async render(req, signal) {
      try {
        return await draw(world, req, 1, signal);
      } catch (e) {
        if (!(e instanceof Error) || !e.message.startsWith('The image is too large')) throw e;
        return draw(world, req, 0.5, signal);
      }
    },
  };
}

/** Re-encodes an image at half size, for providers that reject a request as too large. */
export async function shrink(image: ImagePart): Promise<ImagePart> {
  const bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
  const img = await decode(bytes);
  const { canvas, ctx, width, height } = canvasFor(img.width, img.height, 0.5);
  ctx.drawImage(img, 0, 0, width, height);
  img.close();
  return encode(canvas, image.mediaType === 'image/png' && transparent(ctx, width, height));
}

/** A pasted or dropped file, checked and scaled for sending. Throws a message for the chat box. */
export async function attachment(file: File): Promise<ImagePart & { name: string }> {
  if (!PASTE_TYPES.includes(file.type)) throw new Error(`${file.name || 'That file'} is not a PNG, JPEG, WebP or GIF image.`);
  if (file.size > MAX_PASTE_BYTES) throw new Error(`${file.name || 'That image'} is larger than 16 MiB.`);
  const img = await decode(new Uint8Array(await file.arrayBuffer()));
  const { canvas, ctx, width, height } = canvasFor(img.width, img.height, fit(img.width, img.height));
  ctx.drawImage(img, 0, 0, width, height);
  img.close();
  return { ...(await encode(canvas, transparent(ctx, width, height))), name: file.name || 'pasted image' };
}
````

- [ ] **Step 2: Extend the desktop end-to-end test**

Change `apps/desktop/test/editor.spec.ts`:

````diff
--- a/apps/desktop/test/editor.spec.ts
+++ b/apps/desktop/test/editor.spec.ts
@@ -55,7 +55,12 @@ test('create, link, date, snapshot and reopen', async ({ page }) => {
     return result instanceof Uint8Array ? [...result] : result;
   });
   let replies: string[] = [];
-  await page.exposeFunction('testAiNext', () => replies.shift() ?? 'data: [DONE]\n\n');
+  const bodies: string[] = [];
+  // Records each request body; a reply starting with THROW: makes the request fail with that message.
+  await page.exposeFunction('testAiNext', (body: string) => {
+    bodies.push(body);
+    return replies.shift() ?? 'data: [DONE]\n\n';
+  });
   await page.exposeFunction('testRulesFetch', async (path: string) => {
     if (path.startsWith('documents/'))
       return JSON.stringify({ next: null, results: [{ key: 'srd-2024', name: 'System Reference Document 5.2', display_name: '5e 2024 Rules', gamesystem: { key: '5e-2024' }, publisher: { name: 'Wizards of the Coast' }, licenses: [{ name: 'CC-BY 4.0' }], permalink: 'https://x' }] });
@@ -68,8 +73,10 @@ test('create, link, date, snapshot and reopen', async ({ page }) => {
     (window as any).testAi = {
       status: async () => ({ kind: 'openai', base: 'http://localhost:1/v1', hasKey: false }),
       configure: async () => {},
-      async stream(_body: string, onChunk: (b: Uint8Array) => void) {
-        onChunk(new TextEncoder().encode(await (window as any).testAiNext()));
+      async stream(body: string, onChunk: (b: Uint8Array) => void) {
+        const reply: string = await (window as any).testAiNext(body);
+        if (reply.startsWith('THROW:')) throw new Error(reply.slice(6));
+        onChunk(new TextEncoder().encode(reply));
       },
     };
   }, join(root, 'rules.sqlite'));
@@ -533,6 +540,41 @@ test('create, link, date, snapshot and reopen', async ({ page }) => {
     await expect(changes.getByLabel('Results')).toContainText('Pins on Starter map: done');
     await expect(page.locator('.assistant')).toContainText('No pending proposals.');
     await page.getByRole('button', { name: 'Chat', exact: true }).click();
+    // Vision: view_map sends the drawn map to the model and shows what it saw.
+    replies = [
+      sse({ choices: [{ delta: { tool_calls: [call(0, 'view_map', { map: starter })] }, finish_reason: 'tool_calls' }] }),
+      sse({ choices: [{ delta: { content: 'I see the map.' }, finish_reason: 'stop' }] }),
+    ];
+    await page.getByLabel('Ask the assistant').fill('Look at the starter map');
+    await page.getByLabel('Ask the assistant').press('Enter');
+    await expect(page.locator('.assistant .log')).toContainText('I see the map.');
+    await expect(page.locator('.assistant p.tool', { hasText: 'view map' }).locator('img')).toBeVisible();
+    expect(bodies.at(-1)).toContain('"image_url":{"url":"data:image/jpeg;base64,');
+    await page.locator('.assistant p.tool', { hasText: 'view map' }).getByTitle('Show the image').click();
+    await expect(page.getByRole('dialog', { name: 'Image' }).locator('img')).toBeVisible();
+    await page.getByTitle('Close image').click();
+    // A pasted image goes out with the message; a provider that rejects images gets a text note instead.
+    await page.getByLabel('Attach images').setInputFiles('src-tauri/icons/icon.png');
+    await expect(page.locator('.assistant .attachments img')).toHaveCount(1);
+    await page.getByLabel('Attach images').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
+    await expect(page.locator('.assistant .attachments [role=alert]')).toContainText('not a PNG, JPEG, WebP or GIF');
+    replies = ['THROW:Provider error 400: image input is not supported by this model', sse({ choices: [{ delta: { content: 'Text only.' }, finish_reason: 'stop' }] })];
+    const sentBefore = bodies.length;
+    await page.getByLabel('Ask the assistant').fill('What is this?');
+    await page.getByLabel('Ask the assistant').press('Enter');
+    await expect(page.locator('.assistant .log')).toContainText('Text only.');
+    expect(bodies[sentBefore]).toContain('data:image/');
+    expect(bodies[sentBefore + 1]).toContain('[image omitted: this model cannot read images]');
+    expect(bodies[sentBefore + 1]).not.toContain('data:image/');
+    await expect(page.locator('.assistant .note')).toContainText("This model can't read images");
+    // The model is now text-only: no view tools are offered.
+    replies = [sse({ choices: [{ delta: { content: 'Ok.' }, finish_reason: 'stop' }] })];
+    await page.getByLabel('Ask the assistant').fill('Again');
+    await page.getByLabel('Ask the assistant').press('Enter');
+    await expect(page.locator('.assistant .log')).toContainText('Ok.');
+    const offered = (JSON.parse(bodies.at(-1)!) as { tools: { function: { name: string } }[] }).tools.map((t) => t.function.name);
+    expect(offered).toContain('read_map');
+    expect(offered).not.toContain('view_map');
     await page.getByTitle('Close world').click();
     // The accepted pin is saved where the GM dropped it.
     const saved = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
````

- [ ] **Step 3: Verify**

Run: `pnpm --filter @worldstack/ai test`
Expected: 12 files, 87 tests passed.

Run: `pnpm typecheck`
Expected: no errors.

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: 1 passed, 1 skipped (the native spec needs `NATIVE=1`).

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/test/editor.spec.ts packages/ui/src/assistant.tsx packages/ui/src/style.css packages/ui/src/table.tsx packages/ui/src/vision.ts
git commit -m "feat(ui): image rendering, attachments, thumbnails and the vision switch (plan 8d phase 4)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Manual check (phase 4)**

With Anthropic (`claude-opus-5-5`):
- Ask "Look at the Coast map and suggest where the smugglers' cove should go", and confirm the thumbnail and a proposal with a sensible pin.
- Paste a character sketch and ask it to set it as Mira's portrait (`propose_image`), then accept.

With a text-only Ollama model: attach an image and confirm the text note, that the switch turns off in settings, and that later answers offer no view tools.

Over MCP, call `view_map` from Claude Code and confirm it receives the image.

- [ ] **Docs and PR (phase 4)**

In `apps/desktop/README.md`, add to the Assistant section: "Models that can see images look at your maps (with pins and a coordinate grid drawn on), portraits, battle maps and images you attach (paste, drop or the attach button; up to 4 per message and 20 per conversation). Each image the model saw shows as a thumbnail. If a model can't read images it gets a text note instead and **This model can see images** is switched off for it in Assistant settings." In `docs/HANDOFF.md`, mark Plan 8d implemented with a link to this plan, and update the `ai` test count to 87. Run `graphify update .` if it is installed. Commit (`docs: assistant vision (plan 8d phase 4)`), then push and open the PR against `feat/plan-8d-3-pins`.

---

---

## Self-review notes

- Spec coverage:
  - Phase 1 formatting: Tasks 1–2.
  - Change sets and every entity operation: Tasks 3–5.
  - `list_trash` and `backlinks`: Task 3.
  - Maps, pins and dragging: Tasks 6–7.
  - Image parts, budget, text-only fallback and shrink retry: Task 8.
  - `view_map`, `view_image`, `view_battlemap` and `propose_image`: Task 9.
  - Rendering, attachments, thumbnails and the vision switch: Task 10.
  - MCP images: Task 8 (`mcp.ts`) and Task 10 (`useMcp` passes the image port).
  - Prompt guidance: Tasks 3, 6 and 9.
- Not automated (manual checks per phase): live Anthropic and Ollama behaviour, real Open5e books for `view_battlemap` placement, and an MCP client receiving images.
- Names used across tasks:
  - Change sets: `Op`, `OpPreview`, `ChangeSet`, `OpResult`, `isOp`, `isChangeSet`, `previewOp`, `applyOp`, `listChangeSets`, `saveChangeSet`, `dropChangeSet`, `previewChangeSet`, `applyChangeSet`, `remainingOps`, `changeSetWriter`, `setPinPosition`.
  - Images: `imageSize`, `ImagePart`, `ToolOutput`, `RenderRequest`, `Rendered`, `ImagePort`, `MAX_IMAGES`, `countImages`.
  - UI: `linkEntities`, `ChatMarkdown`, `PinPreview`, `imagePort`, `shrink`, `attachment`, `canSee`.
