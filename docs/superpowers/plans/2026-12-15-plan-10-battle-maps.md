# Plan 10 — Battle maps (VTT-lite) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the GM open their own battle-map image with a square or hex grid and drag tokens on it, kept on this computer only, so Plan 8c can later place AI-built encounters there.

**Architecture:** A pure data model and grid math in `packages/core/src/battlemap.ts`. One SQLite table in the world database (layout v4) with list/save/delete methods on `WorldStore`. A Leaflet view in `packages/ui/src/battlemap.tsx` that draws the image, grid and tokens inside one SVG overlay whose coordinates are image pixels. The navigator gets a "Battle maps" section.

**Tech Stack:** TypeScript, Yjs-free plain JSON, SQLite (existing `Db` port), React 19, Leaflet 1.9.4 (already a `packages/ui` dependency), Vitest, Playwright.

---

## Design decisions (approved 2026-12-15)

Context: [Plan 8 design](../specs/2026-12-15-plan-8-ai-assistant-design.md). Plan 10 is built before 8c.

- **GM screen only.** No player view, no live sync, no fog of war, no initiative or dice.
- **Stored on this computer only.** Battle maps are rows in the world's `world.sqlite`, not Yjs documents. They are never replicated, never written to the Markdown mirror, and never sent to the server. Snapshots include them because a snapshot copies `world.sqlite`. Co-GMs and other devices do not see them. A later plan can move them into GM documents once Plan 9 adds local GM-document storage.
- **Images are ordinary assets** (`WorldStore.putAsset`). When a GM syncs, `syncAssets` uploads every local asset, so the image reaches the server. The server only serves an asset to players when a public document references it, and nothing does, so players cannot fetch it. Document this; do not change `syncAssets`.
- **No storage change notifications.** Do not call `#notify` for battle maps: the sync client schedules a full sync on any notification without an update (`packages/sync-client/src/sync.ts:35-45`). The workspace owns the list in React state and updates it after each save.
- **Coordinates are image pixels** (origin top left). Leaflet's `CRS.Simple` maps them to `latlng = [-y, x]`, the same convention `atlas.tsx` uses.
- **Hex grids are pointy-top.** `size` is the distance between neighbouring centres in a row; odd rows shift right by `size / 2`.
- **Token references:** `{ kind: 'entity', id }` opens that entity; `{ kind: 'statblock', id }` is reserved for Plan 8b/8c (Open5e ids) and only shows the label for now.
- **For Plan 8c:** `WorldStore.listBattleMaps()` is what `list_battlemaps(tags)` will call. `tags` exists for that.

## File structure

| File | Responsibility |
|---|---|
| Create `packages/core/src/battlemap.ts` | Types, `isBattleGrid`, `isBattleToken`, `isBattleMap`, `snap`, `gridPath` |
| Modify `packages/core/src/index.ts` | Export it |
| Create `packages/core/test/battlemap.test.ts` | Validation, snapping and grid path tests |
| Modify `packages/storage/src/migrate.ts` | Layout v4: `battlemaps` table |
| Modify `packages/storage/src/world-store.ts` | `listBattleMaps`, `saveBattleMap`, `deleteBattleMap` |
| Create `packages/storage/test/battlemaps.test.ts` | Persistence, validation, read-only and snapshot tests |
| Create `packages/ui/src/battlemap.tsx` | `BattleMapView`: Leaflet view, grid controls, tokens, tags, delete |
| Modify `packages/ui/src/workspace.tsx` | State, navigator section, "New battle map" panel, canvas switch |
| Modify `packages/ui/src/style.css` | Battle map styles |
| Modify `apps/desktop/test/editor.spec.ts` | End-to-end steps |
| Modify `apps/desktop/README.md`, `docs/HANDOFF.md` | Usage and roadmap |

---

### Task 1: Battle map model and validation

**Files:**
- Create: `packages/core/src/battlemap.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/battlemap.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/core/test/battlemap.test.ts
import { describe, expect, it } from 'vitest';
import { isBattleMap, type BattleMap } from '../src/index.js';

const valid = (): BattleMap => ({
  id: 'b1',
  name: 'Dockside',
  image: 'a'.repeat(64),
  tags: ['docks', 'night'],
  grid: { kind: 'square', size: 70, x: 0, y: 0, feet: 5 },
  tokens: [
    { id: 't1', label: 'Goblin', x: 35, y: 35, cells: 1, color: '#a3392f', ref: { kind: 'statblock', id: 'srd_goblin' } },
    { id: 't2', label: 'Aria', x: 105, y: 35, cells: 1, color: '#2f5fa3' },
  ],
});

describe('isBattleMap', () => {
  it('accepts a complete map, with or without a grid', () => {
    expect(isBattleMap(valid())).toBe(true);
    expect(isBattleMap({ ...valid(), grid: null, tokens: [] })).toBe(true);
  });

  it('rejects malformed maps', () => {
    const bad: unknown[] = [
      { ...valid(), image: '../secret.png' },
      { ...valid(), extra: true },
      { ...valid(), name: '' },
      { ...valid(), tags: ['x'.repeat(41)] },
      { ...valid(), grid: { kind: 'octagon', size: 70, x: 0, y: 0, feet: 5 } },
      { ...valid(), grid: { kind: 'hex', size: 4, x: 0, y: 0, feet: 5 } },
      { ...valid(), tokens: [valid().tokens[0], valid().tokens[0]] },
      { ...valid(), tokens: [{ ...valid().tokens[1], cells: 7 }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], cells: 1.5 }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], color: 'red' }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], x: -1 }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], ref: { kind: 'spell', id: 'x' } }] },
      { ...valid(), tokens: [{ ...valid().tokens[1], hidden: true }] },
      null,
      [],
    ];
    for (const value of bad) expect(isBattleMap(value)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @worldstack/core exec vitest run test/battlemap.test.ts`
Expected: FAIL, `isBattleMap` is not exported.

- [ ] **Step 3: Write minimal implementation**

```ts
// packages/core/src/battlemap.ts
/** GM-only battle maps (Plan 10). Kept in the world database on one computer, never synced. Coordinates are image pixels. */
export type BattleGrid = { kind: 'square' | 'hex'; size: number; x: number; y: number; feet: number };
export type TokenRef = { kind: 'entity' | 'statblock'; id: string };
export type BattleToken = { id: string; label: string; x: number; y: number; cells: number; color: string; ref?: TokenRef };
export type BattleMap = { id: string; name: string; image: string; tags: string[]; grid: BattleGrid | null; tokens: BattleToken[] };

export const MAX_TOKENS = 500;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasKeys = (v: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((k) => k in v) && Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const isText = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isNum = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function isBattleGrid(v: unknown): v is BattleGrid {
  return isObj(v) && hasKeys(v, ['kind', 'size', 'x', 'y', 'feet']) && (v.kind === 'square' || v.kind === 'hex')
    && isNum(v.size, 8, 1000) && isNum(v.x, -1000, 1000) && isNum(v.y, -1000, 1000) && isNum(v.feet, 0.1, 1000);
}

export function isBattleToken(v: unknown): v is BattleToken {
  if (!isObj(v) || !hasKeys(v, ['id', 'label', 'x', 'y', 'cells', 'color'], ['ref'])) return false;
  const ref = v.ref;
  return isText(v.id, 100) && isText(v.label, 100) && isNum(v.x, 0, 100_000) && isNum(v.y, 0, 100_000)
    && Number.isInteger(v.cells) && isNum(v.cells, 1, 6)
    && typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color)
    && (ref === undefined || (isObj(ref) && hasKeys(ref, ['kind', 'id'])
      && (ref.kind === 'entity' || ref.kind === 'statblock') && isText(ref.id, 200)));
}

export function isBattleMap(v: unknown): v is BattleMap {
  if (!isObj(v) || !hasKeys(v, ['id', 'name', 'image', 'tags', 'grid', 'tokens'])) return false;
  const { tags, tokens } = v;
  return isText(v.id, 100) && isText(v.name, 200)
    && typeof v.image === 'string' && /^[a-f0-9]{64}$/.test(v.image)
    && Array.isArray(tags) && tags.length <= 20 && tags.every((t) => isText(t, 40))
    && (v.grid === null || isBattleGrid(v.grid))
    && Array.isArray(tokens) && tokens.length <= MAX_TOKENS && tokens.every(isBattleToken)
    && new Set(tokens.map((t: BattleToken) => t.id)).size === tokens.length;
}
```

Add to `packages/core/src/index.ts` after `export * from './maps.js';`:

```ts
export * from './battlemap.js';
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @worldstack/core exec vitest run test/battlemap.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/battlemap.ts packages/core/src/index.ts packages/core/test/battlemap.test.ts
git commit -m "feat(core): battle map model and validation (plan 10)"
```

---

### Task 2: Grid snapping and grid outline

**Files:**
- Modify: `packages/core/src/battlemap.ts`
- Test: `packages/core/test/battlemap.test.ts`

- [ ] **Step 1: Write the failing tests** (append to the test file, and add `snap, gridPath, type BattleGrid` to its import)

```ts
describe('snap', () => {
  const square: BattleGrid = { kind: 'square', size: 10, x: 0, y: 0, feet: 5 };
  const hex: BattleGrid = { kind: 'hex', size: 10, x: 0, y: 0, feet: 5 };
  const r = 10 / Math.sqrt(3);

  it('leaves points alone without a grid', () => {
    expect(snap(null, 13.2, 7.9)).toEqual([13.2, 7.9]);
  });

  it('snaps odd-sized tokens to square centres and even-sized tokens to corners', () => {
    expect(snap(square, 13, 9)).toEqual([15, 5]);
    expect(snap(square, 13, 9, 3)).toEqual([15, 5]);
    expect(snap(square, 13, 9, 2)).toEqual([10, 10]);
    // cells start at x = 3 and y = -2, so (13, 9) is in the cell centred on (18, 13)
    expect(snap({ ...square, x: 3, y: -2 }, 13, 9)).toEqual([18, 13]);
  });

  it('snaps to the nearest pointy-top hex centre', () => {
    // row 0 centres: (5, r), (15, r); row 1 (shifted): (10, 2.5r), (20, 2.5r)
    const near = ([x, y]: [number, number], ex: number, ey: number) => {
      expect(x).toBeCloseTo(ex, 9);
      expect(y).toBeCloseTo(ey, 9);
    };
    near(snap(hex, 5, r), 5, r);
    near(snap(hex, 6, r + 1), 5, r);
    near(snap(hex, 11, 2.5 * r - 1), 10, 2.5 * r);
    near(snap(hex, 19, 2.5 * r), 20, 2.5 * r);
    // every result is a centre, and no centre is nearer than the one returned
    for (const [x, y] of [[0, 0], [7.3, 12.1], [33, 41], [2, 9]] as const) {
      const [cx, cy] = snap(hex, x, y);
      expect(Math.hypot(cx - x, cy - y)).toBeLessThanOrEqual(r + 1e-9);
    }
  });
});

describe('gridPath', () => {
  it('draws square grid lines across the image', () => {
    const d = gridPath({ kind: 'square', size: 50, x: 0, y: 0, feet: 5 }, 100, 100);
    for (const line of ['M0 0V100', 'M50 0V100', 'M100 0V100', 'M0 0H100', 'M0 50H100', 'M0 100H100'])
      expect(d).toContain(line);
  });

  it('draws one closed outline per hex cell covering the image', () => {
    const d = gridPath({ kind: 'hex', size: 50, x: 0, y: 0, feet: 5 }, 100, 100);
    expect(d.split('Z').length - 1).toBeGreaterThanOrEqual(6);
  });

  it('gives up on grids too dense to draw', () => {
    expect(gridPath({ kind: 'hex', size: 8, x: 0, y: 0, feet: 5 }, 10_000, 10_000)).toBe('');
    expect(gridPath(null, 100, 100)).toBe('');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @worldstack/core exec vitest run test/battlemap.test.ts`
Expected: FAIL, `snap` and `gridPath` are not exported.

- [ ] **Step 3: Write minimal implementation** (append to `packages/core/src/battlemap.ts`)

```ts
const ROOT3 = Math.sqrt(3);
/** Cells beyond this are not drawn; the grid still snaps. */
export const MAX_GRID_CELLS = 20_000;

function hexCentre(g: BattleGrid, col: number, row: number): [number, number] {
  const r = g.size / ROOT3;
  return [g.x + g.size / 2 + col * g.size + (row & 1 ? g.size / 2 : 0), g.y + r + row * 1.5 * r];
}

/** Moves an image-pixel point to where a token of `cells` cells belongs on the grid. */
export function snap(grid: BattleGrid | null, x: number, y: number, cells = 1): [number, number] {
  if (!grid) return [x, y];
  if (grid.kind === 'square') {
    const s = grid.size;
    const half = cells % 2 ? 0.5 : 0; // odd tokens sit on a cell centre, even tokens on a corner
    const to = (v: number, origin: number) => origin + (Math.round((v - origin) / s - half) + half) * s;
    return [to(x, grid.x), to(y, grid.y)];
  }
  // A point lies within reach of at most two rows; in each row the nearest centre is the nearest column.
  const r = grid.size / ROOT3;
  const first = Math.floor((y - grid.y - r) / (1.5 * r));
  let best: [number, number] = [x, y];
  let distance = Infinity;
  for (const row of [first, first + 1]) {
    const col = Math.round((x - grid.x - grid.size / 2 - (row & 1 ? grid.size / 2 : 0)) / grid.size);
    const centre = hexCentre(grid, col, row);
    const d = (centre[0] - x) ** 2 + (centre[1] - y) ** 2;
    if (d < distance) [distance, best] = [d, centre];
  }
  return best;
}

const n = (v: number) => +v.toFixed(2);

/** SVG path data for the grid over a `width` × `height` image, or '' when there is no grid or it is too dense. */
export function gridPath(grid: BattleGrid | null, width: number, height: number): string {
  if (!grid) return '';
  const s = grid.size;
  if (grid.kind === 'square') {
    if ((width / s) * (height / s) > MAX_GRID_CELLS) return '';
    let d = '';
    for (let x = ((grid.x % s) + s) % s; x <= width; x += s) d += `M${n(x)} 0V${height}`;
    for (let y = ((grid.y % s) + s) % s; y <= height; y += s) d += `M0 ${n(y)}H${width}`;
    return d;
  }
  const r = s / ROOT3;
  const rows = [Math.floor((-grid.y - r) / (1.5 * r)) - 1, Math.ceil((height - grid.y) / (1.5 * r)) + 1];
  const cols = [Math.floor(-grid.x / s) - 1, Math.ceil((width - grid.x) / s) + 1];
  if ((rows[1]! - rows[0]!) * (cols[1]! - cols[0]!) > MAX_GRID_CELLS) return '';
  let d = '';
  for (let row = rows[0]!; row <= rows[1]!; row++) {
    for (let col = cols[0]!; col <= cols[1]!; col++) {
      const [cx, cy] = hexCentre(grid, col, row);
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI / 3) * i - Math.PI / 2; // pointy top
        d += `${i ? 'L' : 'M'}${n(cx + r * Math.cos(angle))} ${n(cy + r * Math.sin(angle))}`;
      }
      d += 'Z';
    }
  }
  return d;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @worldstack/core exec vitest run test/battlemap.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Run the whole core suite and typecheck**

Run: `pnpm --filter @worldstack/core test && pnpm --filter @worldstack/core typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/battlemap.ts packages/core/test/battlemap.test.ts
git commit -m "feat(core): square and hex grid snapping for battle maps"
```

---

### Task 3: Store battle maps in the world database

**Files:**
- Modify: `packages/storage/src/migrate.ts` (constants near the top, `DB_VERSION` and `STEPS`)
- Modify: `packages/storage/src/world-store.ts` (imports at lines 2–5; new methods after `assetPath`)
- Test: `packages/storage/test/battlemaps.test.ts`

- [ ] **Step 1: Check for tests that hard-code the layout version**

Run: `grep -rn "user_version\|DB_VERSION\|toBe(3)" packages/storage/test`
Expected: only `migrate.test.ts` uses the `DB_VERSION` constant. If any test hard-codes `3` as the layout, change it to `DB_VERSION`.

- [ ] **Step 2: Write the failing test**

```ts
// packages/storage/test/battlemaps.test.ts
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, type BattleMap } from '@worldstack/core';
import { StorageError, WorldStore } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const quiet = { snapshotOnOpen: false };
const map = (id: string, name: string): BattleMap => ({
  id, name, image: 'b'.repeat(64), tags: ['docks'],
  grid: { kind: 'hex', size: 60, x: 0, y: 0, feet: 5 },
  tokens: [{ id: 't1', label: 'Goblin', x: 30, y: 35, cells: 1, color: '#a3392f' }],
});

describe('battle maps', () => {
  it('saves, replaces, lists and deletes battle maps across reopen', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveBattleMap(map('b1', 'Dockside'));
    await world.saveBattleMap(map('b2', 'Crypt'));
    await world.saveBattleMap({ ...map('b1', 'Dockside'), tokens: [] });
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    const list = await again.listBattleMaps();
    expect(list.map((m) => m.name)).toEqual(['Crypt', 'Dockside']);
    expect(list.find((m) => m.id === 'b1')?.tokens).toEqual([]);
    await again.deleteBattleMap('b2');
    expect((await again.listBattleMaps()).map((m) => m.id)).toEqual(['b1']);
    await again.close();
  });

  it('refuses invalid maps', async () => {
    const world = await WorldStore.create(await tempDir(), { name: 'Ashfall' }, nodePlatform);
    await expect(world.saveBattleMap({ ...map('b1', 'Bad'), image: 'nope' })).rejects.toThrow(StorageError);
    await world.saveBattleMap(map('b1', 'Dockside'));
    expect(await world.listBattleMaps()).toHaveLength(1);
    await world.close();
  });

  it('cannot change battle maps in a read-only world', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveBattleMap(map('b1', 'Dockside'));
    world.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    await world.close();
    const ro = await WorldStore.open(dir, nodePlatform, quiet);
    expect(await ro.listBattleMaps()).toHaveLength(1);
    await expect(ro.saveBattleMap(map('b2', 'Crypt'))).rejects.toThrow(StorageError);
    await expect(ro.deleteBattleMap('b1')).rejects.toThrow(StorageError);
    await ro.close();
  });

  it('keeps battle maps in snapshots', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveBattleMap(map('b1', 'Dockside'));
    const snapshot = await world.snapshot();
    await world.close();
    const restored = await WorldStore.restoreSnapshot(dir, snapshot, join(await tempDir(), 'restored'), nodePlatform, quiet);
    expect((await restored.listBattleMaps()).map((m) => m.id)).toEqual(['b1']);
    await restored.close();
  });
});
```

Add `import { join } from 'node:path';` at the top. If `restoreSnapshot` rejects the target folder, copy the call from the existing snapshot tests in `world-store.test.ts`.

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm --filter @worldstack/storage exec vitest run test/battlemaps.test.ts`
Expected: FAIL, `saveBattleMap` is not a function.

- [ ] **Step 4: Add layout v4** in `packages/storage/src/migrate.ts`

After the `V3` constant:

```ts
/** Battle maps (Plan 10): GM-only, kept on this computer, never synced or mirrored. `data` is a core BattleMap as JSON. */
const V4 = `
CREATE TABLE battlemaps (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
`;
```

Change `export const DB_VERSION = 3;` to `export const DB_VERSION = 4;` and `const STEPS = [V1, V2, V3];` to `const STEPS = [V1, V2, V3, V4];`.

- [ ] **Step 5: Add the store methods** in `packages/storage/src/world-store.ts`

Add `isBattleMap` to the `@worldstack/core` import list and add `import type { BattleMap } from '@worldstack/core';`. Then, after the `assetPath` method:

```ts
  /**
   * Battle maps live only in this world's database: never replicated, mirrored or sent to the server.
   * Deliberately no #notify: the sync client schedules a full sync on any notification without an update.
   */
  async listBattleMaps(): Promise<BattleMap[]> {
    this.#assertOpen();
    const rows = await this.queue.run(() => this.db.all<{ data: string }>('SELECT data FROM battlemaps'));
    const maps = rows.flatMap((row) => {
      try {
        const value: unknown = JSON.parse(row.data);
        return isBattleMap(value) ? [value] : [];
      } catch {
        return [];
      }
    });
    return maps.sort((a, b) => a.name.localeCompare(b.name));
  }

  async saveBattleMap(map: BattleMap): Promise<void> {
    this.#assertWritable();
    if (!isBattleMap(map)) throw new StorageError('Invalid battle map');
    await this.queue.run(() => this.db.run(
      'INSERT OR REPLACE INTO battlemaps(id, data, updated) VALUES (?, ?, ?)',
      [map.id, JSON.stringify(map), Date.now()],
    ));
  }

  async deleteBattleMap(id: string): Promise<void> {
    this.#assertWritable();
    await this.queue.run(() => this.db.run('DELETE FROM battlemaps WHERE id = ?', [id]));
  }
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `pnpm --filter @worldstack/storage test && pnpm --filter @worldstack/storage typecheck`
Expected: all pass, including the existing migrate tests at layout 4.

- [ ] **Step 7: Commit**

```bash
git add packages/storage/src/migrate.ts packages/storage/src/world-store.ts packages/storage/test/battlemaps.test.ts
git commit -m "feat(storage): keep battle maps in the world database (layout v4)"
```

---

### Task 4: Battle map view

**Files:**
- Create: `packages/ui/src/battlemap.tsx`
- Modify: `packages/ui/src/style.css`

There are no UI unit tests in this repo; Task 6 covers this view end to end.

- [ ] **Step 1: Create the component**

```tsx
// packages/ui/src/battlemap.tsx
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as C from '@worldstack/core';
import { Icon } from './icon.js';
import type { Context } from './workspace.js';

const COLORS = ['#a3392f', '#2f5fa3', '#3f8a4a', '#8a6d2f', '#6b3fa3'];
type Props = { ctx: Context; map: C.BattleMap; save: (next: C.BattleMap) => void; remove: () => void };
type View = { leaflet: L.Map; url: string; width: number; height: number };
type Draft = Omit<C.BattleToken, 'id' | 'x' | 'y'>;

export function BattleMapView({ ctx, map, save, remove }: Props) {
  const { world, entries, run, visit } = ctx;
  const container = useRef<HTMLDivElement>(null);
  const [svg] = useState(() => document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  const [view, setView] = useState<View>();
  const [retry, reload] = useState(0);
  const [token, setToken] = useState<Draft>({ label: '', cells: 1, color: COLORS[0]! });
  const [placing, setPlacing] = useState(false);
  const editable = world.health.ok && world.access === 'readwrite';
  const cell = map.grid?.size ?? 50;

  const toImage = (leaflet: L.Map, e: MouseEvent): [number, number] => {
    const p = leaflet.mouseEventToLatLng(e);
    return [p.lng, -p.lat];
  };
  const fit = (v: View, x: number, y: number, cells: number): [number, number] => {
    const [sx, sy] = C.snap(map.grid, x, y, cells);
    return [Math.min(Math.max(sx, 0), v.width), Math.min(Math.max(sy, 0), v.height)];
  };

  const place = useEffectEvent((e: L.LeafletMouseEvent) => {
    if (!placing || !view || !editable || !token.label.trim()) return;
    const [x, y] = fit(view, e.latlng.lng, -e.latlng.lat, token.cells);
    save({ ...map, tokens: [...map.tokens, { ...token, label: token.label.trim(), id: C.newId(), x, y }] });
    setPlacing(false);
  });

  useEffect(() => {
    let live = true;
    let url = '';
    const node = container.current!;
    const leaflet = L.map(node, { crs: L.CRS.Simple, minZoom: -10, maxZoom: 5, zoomSnap: 0, attributionControl: false });
    const observer = new ResizeObserver(() => leaflet.invalidateSize());
    observer.observe(node);
    leaflet.on('click', place);
    run(async () => {
      const bytes = await world.readAsset(map.image);
      if (!live) return;
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!live) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      const bounds = L.latLngBounds([0, 0], [-height, width]);
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      L.svgOverlay(svg, bounds, { interactive: false }).addTo(leaflet);
      leaflet.fitBounds(bounds).setMaxBounds(bounds.pad(0.5));
      setView({ leaflet, url, width, height });
    });
    return () => {
      live = false;
      observer.disconnect();
      leaflet.remove();
      URL.revokeObjectURL(url);
      setView(undefined);
    };
  }, [map.image, retry]);

  function setGrid(change: Partial<C.BattleGrid> | null) {
    const grid = change === null ? null : { ...(map.grid ?? { kind: 'square', size: 70, x: 0, y: 0, feet: 5 }), ...change };
    if (grid === null || C.isBattleGrid(grid)) save({ ...map, grid });
  }
  const linked = new Map(entries.map((e) => [e.id, e]));

  return (
    <section className="battle">
      <div ref={container} className={'map-view' + (placing ? ' placing' : '')} role="region" aria-label={map.name} />
      {view && createPortal(
        <>
          <image href={view.url} width={view.width} height={view.height} />
          <path className="grid" d={C.gridPath(map.grid, view.width, view.height)} vectorEffect="non-scaling-stroke" />
          {map.tokens.map((t) => (
            <Token
              key={t.id}
              token={t}
              cell={cell}
              editable={editable}
              toImage={(e) => toImage(view.leaflet, e)}
              move={(x, y) => {
                const [fx, fy] = fit(view, x, y, t.cells);
                save({ ...map, tokens: map.tokens.map((o) => (o.id === t.id ? { ...o, x: fx, y: fy } : o)) });
              }}
              open={() => t.ref?.kind === 'entity' && linked.has(t.ref.id) && visit(t.ref.id)}
            />
          ))}
        </>,
        svg,
      )}
      <div className="row floating battle-tools">
        <small title="Battle maps are kept on this computer only and are never shown to players">GM only · this computer</small>
        <label>
          Grid
          <select
            aria-label="Grid"
            value={map.grid?.kind ?? ''}
            disabled={!editable}
            onChange={(e) => setGrid(e.target.value ? { kind: e.target.value as 'square' | 'hex' } : null)}
          >
            <option value="">None</option>
            <option value="square">Square</option>
            <option value="hex">Hex</option>
          </select>
        </label>
        {map.grid && (
          <span key={map.id + map.grid.kind} className="row">
            {([['size', 'Cell size (px)'], ['x', 'Offset X'], ['y', 'Offset Y'], ['feet', 'Feet per cell']] as const).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  aria-label={label}
                  defaultValue={map.grid![key]}
                  disabled={!editable}
                  onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setGrid({ [key]: e.target.valueAsNumber } as Partial<C.BattleGrid>)}
                />
              </label>
            ))}
          </span>
        )}
        <input
          aria-label="Tags"
          placeholder="Tags, comma separated"
          defaultValue={map.tags.join(', ')}
          disabled={!editable}
          onBlur={(e) => {
            const tags = [...new Set(e.target.value.split(',').map((t) => t.trim()).filter(Boolean))].slice(0, 20);
            if (tags.every((t) => t.length <= 40)) save({ ...map, tags });
          }}
        />
        {view ? (
          <button onClick={() => view.leaflet.fitBounds([[0, 0], [-view.height, view.width]])}>
            <Icon name="expand" /> Fit map
          </button>
        ) : (
          <button onClick={() => reload(retry + 1)}>Reload image</button>
        )}
        {editable && (
          <button onClick={remove}>
            <Icon name="trash" /> Delete battle map
          </button>
        )}
      </div>
      <details className="pins floating" open>
        <summary>
          <Icon name="map-pin" /> Tokens · {map.tokens.length}
        </summary>
        {editable && (
          <div className="row">
            <input
              placeholder="Token label"
              value={token.label}
              maxLength={100}
              onChange={(e) => setToken({ ...token, label: e.target.value })}
            />
            <select aria-label="Token size" value={token.cells} onChange={(e) => setToken({ ...token, cells: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}×{n}</option>)}
            </select>
            <select aria-label="Token colour" value={token.color} onChange={(e) => setToken({ ...token, color: e.target.value })}>
              {COLORS.map((c) => <option key={c} value={c} style={{ color: c }}>■ {c}</option>)}
            </select>
            <select
              aria-label="Token links to"
              value={token.ref?.id ?? ''}
              onChange={(e) => {
                const { ref: _, ...rest } = token;
                setToken(e.target.value ? { ...rest, ref: { kind: 'entity', id: e.target.value } } : rest);
              }}
            >
              <option value="">No link</option>
              {entries.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
            <button className="primary" disabled={!token.label.trim() || !view} aria-pressed={placing} onClick={() => setPlacing(!placing)}>
              Place token
            </button>
            {placing && <span>Click the map to place it</span>}
          </div>
        )}
        {map.tokens.map((t) => (
          <div key={t.id} className="row">
            <span style={{ color: t.color }}>●</span>
            {t.ref?.kind === 'entity' && linked.has(t.ref.id) ? (
              <button onClick={() => visit(t.ref!.id)}>{t.label}</button>
            ) : (
              <span>{t.label}</span>
            )}
            {editable && (
              <button aria-label={'Remove token ' + t.label} onClick={() => save({ ...map, tokens: map.tokens.filter((o) => o.id !== t.id) })}>
                <Icon name="trash" /> Remove
              </button>
            )}
          </div>
        ))}
      </details>
    </section>
  );
}

function Token({ token, cell, editable, toImage, move, open }: {
  token: C.BattleToken;
  cell: number;
  editable: boolean;
  toImage: (e: MouseEvent) => [number, number];
  move: (x: number, y: number) => void;
  open: () => void;
}) {
  const ref = useRef<SVGGElement>(null);
  const [at, setAt] = useState<[number, number]>();
  const onMove = useEffectEvent(move);
  const onOpen = useEffectEvent(open);
  const where = useEffectEvent(toImage);
  // Native listeners on the token run before Leaflet's on the map container, so a token drag never pans the map.
  useLayoutEffect(() => {
    const el = ref.current!;
    L.DomEvent.disableClickPropagation(el as unknown as HTMLElement);
    let start: { x: number; y: number } | undefined;
    const down = (e: PointerEvent) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY };
      if (editable) el.setPointerCapture(e.pointerId);
    };
    const over = (e: PointerEvent) => {
      if (start && editable) setAt(where(e));
    };
    const up = (e: PointerEvent) => {
      if (!start) return;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4;
      start = undefined;
      setAt(undefined);
      if (moved && editable) onMove(...where(e));
      else onOpen();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', over);
    el.addEventListener('pointerup', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', over);
      el.removeEventListener('pointerup', up);
    };
  }, [editable]);
  const [x, y] = at ?? [token.x, token.y];
  const radius = (token.cells * cell) / 2 - cell * 0.06;
  return (
    <g ref={ref} className="token" data-token={token.id} transform={`translate(${x} ${y})`}>
      <title>{token.label}</title>
      <circle r={radius} fill={token.color} />
      <text fontSize={cell * 0.38}>{token.label.slice(0, 2)}</text>
    </g>
  );
}
```

- [ ] **Step 2: Add styles** to `packages/ui/src/style.css`

The toolbar and token list reuse the existing `.floating` and `.pins` styles. Append at the end of the file:

```css
.battle,
.battle .map-view {
  position: absolute;
  inset: 0;
  isolation: isolate;
}
.battle .map-view {
  background: var(--surface);
}
.battle .map-view.placing {
  cursor: crosshair;
}
.battle-tools {
  bottom: 18px;
  right: 16px;
  padding: 4px 8px;
  max-width: 75%;
  flex-wrap: wrap;
}
.battle-tools input[type='number'] {
  width: 5.5em;
}
.battle .grid {
  fill: none;
  stroke: currentColor;
  stroke-opacity: 0.45;
  stroke-width: 1;
}
.battle g.token {
  pointer-events: auto;
  cursor: grab;
}
.battle g.token circle {
  stroke: #fff;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.battle g.token text {
  fill: #fff;
  font-weight: 600;
  text-anchor: middle;
  dominant-baseline: central;
  pointer-events: none;
}
```

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @worldstack/ui typecheck`
Expected: no errors. If `L.DomEvent.disableClickPropagation` rejects an SVG element type, keep the `as unknown as HTMLElement` cast; it works on any element at runtime.

- [ ] **Step 4: Commit**

```bash
git add packages/ui/src/battlemap.tsx packages/ui/src/style.css
git commit -m "feat(ui): battle map view with grid and draggable tokens"
```

---

### Task 5: Workspace integration

**Files:**
- Modify: `packages/ui/src/workspace.tsx`

- [ ] **Step 1: Import the view and add state**

Add to the imports:

```ts
import { BattleMapView } from './battlemap.js';
```

Next to `const [selectedMap, setMap] = useState('');` (line 40):

```ts
  const [battles, setBattles] = useState<C.BattleMap[]>([]);
  const [battle, setBattle] = useState('');
```

After the `previousMap` effect (around line 120):

```ts
  // Battle maps are local rows, not Yjs docs, so the workspace holds the list and updates it after each write.
  useEffect(() => {
    let live = true;
    run(async () => {
      const list = await world.listBattleMaps();
      if (live) setBattles(list);
    });
    return () => {
      live = false;
    };
  }, [world]);
  const local = world.health.ok && world.access === 'readwrite';
  const active = battles.find((b) => b.id === battle);
  function saveBattle(next: C.BattleMap) {
    setBattles((list) => list.map((b) => (b.id === next.id ? next : b)));
    run(() => world.saveBattleMap(next));
  }
  function removeBattle(target: C.BattleMap) {
    if (!confirm(`Delete battle map "${target.name}"? This can't be undone.`)) return;
    run(async () => {
      await world.deleteBattleMap(target.id);
      setBattles((list) => list.filter((b) => b.id !== target.id));
      setBattle('');
    });
  }
```

In `selectMap(id)`, add `setBattle('');` as its first line so choosing a map leaves the battle map.

- [ ] **Step 2: Navigator section**

Directly after `{!maps.length && !query && <p>No maps yet</p>}`:

```tsx
          <div className="row section-label">
            <small>Battle maps</small>
            {local && (
              <button title="New battle map" onClick={() => setPanel('New battle map')}>
                <Icon name="plus" />
              </button>
            )}
          </div>
          {battles
            .filter((b) => !query || b.name.toLowerCase().includes(query.toLowerCase()))
            .map((b) => (
              <button
                key={b.id}
                className={active?.id === b.id ? 'active' : ''}
                onClick={() => {
                  setBattle(b.id);
                  hideDrawer();
                  if (layout !== 'Normal') toggleNav(false);
                }}
              >
                <Icon name="shield" />
                {b.name}
              </button>
            ))}
```

- [ ] **Step 3: Show the battle map on the canvas**

Replace the opening of the canvas conditional:

```tsx
        {map ? (
          <>
            <Page key={map.id}
```

with:

```tsx
        {active ? (
          <BattleMapView key={active.id} ctx={ctx} map={active} save={saveBattle} remove={() => removeBattle(active)} />
        ) : map ? (
          <>
            <Page key={map.id}
```

(`ctx` is the `Context` object the workspace already passes to `Page`; use the same variable.)

- [ ] **Step 4: "New battle map" panel**

After the `{(panel === 'New entity' || panel === 'New map') && manager && ( … )}` block:

```tsx
        {panel === 'New battle map' && local && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const file = f.get('image');
              run(async () => {
                if (!(file instanceof File) || !/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024)
                  throw Error('Choose a PNG, JPEG or WebP up to 16 MiB');
                const url = URL.createObjectURL(file);
                try {
                  const image = new Image();
                  image.src = url;
                  await image.decode();
                } finally {
                  URL.revokeObjectURL(url);
                }
                const hash = await world.putAsset(new Uint8Array(await file.arrayBuffer()), file.type.slice(6));
                const created: C.BattleMap = {
                  id: C.newId(), name: String(f.get('name')).trim(), image: hash, tags: [], grid: null, tokens: [],
                };
                await world.saveBattleMap(created);
                setBattles((list) => [...list, created].sort((a, b) => a.name.localeCompare(b.name)));
                setBattle(created.id);
                setPanel('');
              });
            }}
          >
            <p>Kept on this computer only. Players never see battle maps.</p>
            <input required autoFocus name="name" maxLength={200} placeholder="Battle map name" />
            <label>
              Image
              <input required type="file" name="image" aria-label="Battle map image" accept="image/png,image/jpeg,image/webp" />
            </label>
            <button className="primary">Create battle map</button>
          </form>
        )}
```

- [ ] **Step 5: Typecheck and run the unit suites**

Run: `pnpm typecheck && pnpm test`
Expected: all pass.

- [ ] **Step 6: Manual check in the browser build**

Run: `pnpm --filter @worldstack/desktop build`, then open the built app the way `apps/desktop/README.md` describes. Create a battle map, set a hex grid, place two tokens, drag one, reload the world and confirm both tokens remain where you left them. Confirm dragging a token does not pan the map and clicking the background while not placing does nothing.

- [ ] **Step 7: Commit**

```bash
git add packages/ui/src/workspace.tsx
git commit -m "feat(ui): battle maps in the navigator and canvas"
```

---

### Task 6: End-to-end test

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts` (before the final `await page.getByTitle('Close world').click();` and `expect(errors).toEqual([]);` at the end of the test)

- [ ] **Step 1: Add the steps**

```ts
    await page.getByTitle('New battle map').click();
    await fill('Battle map name', 'Dockside');
    await page.getByLabel('Battle map image').setInputFiles('src-tauri/icons/icon.png');
    await click('Create battle map');
    await expect(page.locator('.battle image')).toBeAttached();
    await page.getByLabel('Grid', { exact: true }).selectOption('hex');
    await expect(page.locator('.battle path.grid')).toHaveAttribute('d', /Z/);
    await fill('Token label', 'Goblin');
    await click('Place token');
    await page.locator('.battle .map-view').click();
    await expect(page.locator('.battle g.token')).toHaveCount(1);
    await page.getByTitle('Close world').click();
    await click('Open world folder');
    await click('Dockside');
    await expect(page.locator('.battle g.token')).toHaveCount(1);
    page.once('dialog', (dialog) => dialog.accept());
    await click('Delete battle map');
    await expect(page.locator('nav')).not.toContainText('Dockside');
```

- [ ] **Step 2: Run it**

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: PASS, with no page errors. If `click('Dockside')` matches more than one element, use `page.locator('nav').getByText('Dockside', { exact: true }).click()`.

- [ ] **Step 3: Commit**

```bash
git add apps/desktop/test/editor.spec.ts
git commit -m "test(desktop): battle map end to end"
```

---

### Task 7: Documentation

**Files:**
- Modify: `apps/desktop/README.md` (new section after "Interactive maps")
- Modify: `docs/HANDOFF.md` (Plan 10 row; test counts line)

- [ ] **Step 1: README section**

```markdown
## Battle maps

Battle maps are for the GM's screen. Choose **+** beside **Battle maps** in the navigator, name the map and upload a PNG, JPEG or WebP up to 16 MiB. Pick a square or hex grid and set the cell size, offset and feet per cell until the grid lines up with the image. Type a token label, choose its size, colour and an optional linked entity, choose **Place token** and click the map. Drag tokens to move them; they snap to the grid. Click a linked token to open its entity. Remove tokens from the token list.

Battle maps are stored in this world's database on this computer only. They are not synced, not written to the Markdown mirror and not shown to players. Snapshots include them. When a GM syncs, the image file is uploaded with the world's other images, but only GMs can download it.
```

- [ ] **Step 2: Roadmap row** in `docs/HANDOFF.md`

Replace the Plan 10 row with:

```markdown
| 10 Battle maps (VTT-lite) | [Plan 10](superpowers/plans/2026-12-15-plan-10-battle-maps.md): `packages/core` (battlemap), `packages/storage` (layout v4), `packages/ui` | implemented; GM-only, stored on this computer, not synced |
```

Update the "Tests at this point" line with the new counts from `pnpm test`.

- [ ] **Step 3: Refresh the code graph** (AGENTS.md asks for this after code changes)

Run: `graphify update .`
Expected: completes without errors. If `graphify` is not installed, skip and mention it in the PR.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/README.md docs/HANDOFF.md
git commit -m "docs: battle maps usage and roadmap"
```

---

## Self-review notes

- Spec coverage: grid (square and hex, size, offset, feet), draggable tokens linked to an entity or stat block, GM-only, no live sync, `tags` and `listBattleMaps` for 8c. Out of scope by decision: fog, initiative, dice, player view, sync.
- Names used across tasks: `BattleMap`, `BattleGrid`, `BattleToken`, `TokenRef`, `isBattleMap`, `isBattleGrid`, `isBattleToken`, `snap`, `gridPath`, `MAX_TOKENS`, `MAX_GRID_CELLS`, `listBattleMaps`, `saveBattleMap`, `deleteBattleMap`, `BattleMapView`.
- Known limit: number inputs save on every valid keystroke, one small SQLite write each. Fine for a local table.
