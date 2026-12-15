# Plan 8c — Table assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At the table, the GM asks for an encounter or an NPC and gets a varied, world-grounded result as a card in seconds: encounters with balanced monsters and stat blocks placed on one of their battle maps, NPCs ready to stall the party, and fairness checks backed by real encounter math.

**Architecture:** `packages/ai/src/table/` adds pure, tested pieces (encounter budget math, seeded random picks, inspiration tables, a name blocklist, token placement, card validation, generation history) and the tools that use them (`rate_encounter`, `list_battlemaps`, `show_encounter`, `show_npc`). The UI gets a **Create** mode next to **Ask**, party settings, and card components with Keep, Reroll and a nudge field. Everything reaches the assistant through the 8a `Extension` hook.

**Tech Stack:** TypeScript, Vitest, React 19, Playwright.

**Depends on:** Plans 8a, 8b and 10 (battle maps, already on `feat/plan-10-battle-maps`).

---

## Facts used

- **XP budget per character (SRD 5.2 / 2024 rules), Low / Moderate / High:** 1: 50/75/100 · 2: 100/150/200 · 3: 150/225/400 · 4: 250/375/500 · 5: 500/750/1100 · 6: 600/1000/1400 · 7: 750/1300/1700 · 8: 1000/1700/2100 · 9: 1300/2000/2600 · 10: 1600/2300/3100 · 11: 1900/2900/4100 · 12: 2200/3700/4700 · 13: 2600/4200/5400 · 14: 2900/4900/6200 · 15: 3300/5400/7800 · 16: 3800/6100/9800 · 17: 4500/7200/11700 · 18: 5000/8700/14200 · 19: 5500/10700/17200 · 20: 6400/13200/22000. The budget is the table value times the number of characters; monster XP adds up at face value with no group multiplier. Check these numbers against the SRD 5.2 PDF before release.
- **Guidance from the same section:** more than two creatures per character raises the risk of a lucky streak (use fragile creatures); a creature whose CR is above the party's level can drop a character in one action; more than two or three different stat blocks is hard to run.
- Open5e creatures carry `experience_points`, so the budget uses each stat block's own XP.
- Plan 10 battle maps: `BattleMap { id, name, image, tags, grid, tokens }`, `BattleToken { id, label, x, y, cells, color, ref? }` in image pixels, `snap(grid, x, y, cells)`, `WorldStore.listBattleMaps/saveBattleMap`. Workspace keeps `battles` in state and selects one with `setBattle(id)`.

## Decisions

- **Ask and Create.** The assistant input gets two buttons. **Ask** (Enter) runs the `precise` model as in 8a. **Create** (Ctrl+Enter) runs the `creative` model and adds this request's seeds and the recent history to the user message, so the system prompt stays cacheable.
- **Variety comes from code, not from asking the model to be random:** seeds are drawn with a seeded PRNG from the world's own facts and from inspiration tables; the last 30 generated names, monsters and twists are sent as exclusions; recent monster ids go into `find_monsters` `exclude_ids`; a short blocklist rejects names models overuse. Every Reroll draws new seeds.
- **Cards come from tool calls.** The model calls `show_encounter` or `show_npc`; the tool validates the card (and for encounters attaches the computed difficulty) and the UI renders it. Invalid cards go back to the model as tool errors so it fixes them. No forced `tool_choice` (Claude Opus 5.5 rejects it).
- **Keep NPC** creates an entity in a type the GM picks (default: a type named Character), with the card as page text. **Until Plan 9 adds secrets, a kept NPC is visible to players in a synced world**; Keep asks for confirmation when the world is synced. (Deviation from the design, which assumed secret-by-default.)
- **Encounters are not saved as entities** (they would be visible to players). **Place on battle map** copies the chosen battle map with the monsters placed as tokens linked to their stat blocks, and opens it. Battle maps are GM-only.
- **Party** is a local setting per world: chosen Character entities with a level each. The level is read from a number field labelled `Level` when the type has one; otherwise the GM types it.
- **Generation history** uses the 8a `local` table (kind `generated`), capped at 200 rows.

## File structure

| File | Responsibility |
|---|---|
| Create `packages/ai/src/table/encounter.ts` | XP table, `rateEncounter`, CR and size helpers |
| Create `packages/ai/src/table/random.ts` | `mulberry32`, `pick` |
| Create `packages/ai/src/table/seeds.ts` | Inspiration tables, name blocklist, `worldFacts`, `drawSeeds` |
| Create `packages/ai/src/table/place.ts` | `placeTokens` on a battle map |
| Create `packages/ai/src/table/cards.ts` | `NpcCard`, `EncounterCard`, validators |
| Create `packages/ai/src/table/history.ts` | `recordGenerated`, `recentGenerated` |
| Create `packages/ai/src/table/party.ts` | Party setting and level lookup |
| Create `packages/ai/src/table/tools.ts` | `tableTools`, `tablePrompt`, `createRequest` |
| Create `packages/ai/test/table.test.ts` | Tests |
| Create `packages/ui/src/table.tsx`; modify `assistant.tsx`, `workspace.tsx`, `style.css` | Create mode, cards, party settings, battle map hand-off |
| Modify `apps/desktop/test/editor.spec.ts`, `apps/desktop/README.md`, `docs/HANDOFF.md` | Tests and docs |

---

### Task 1: Encounter math

**Files:**
- Create: `packages/ai/src/table/encounter.ts`
- Test: `packages/ai/test/table.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/ai/test/table.test.ts
import { describe, expect, it } from 'vitest';
import { BUDGET, cellsForSize, rateEncounter } from '../src/table/encounter.js';

describe('rateEncounter', () => {
  it('uses the SRD 5.2 per-character budget, summed per character', () => {
    expect(BUDGET[5]).toEqual([500, 750, 1100]);
    expect(BUDGET[20]).toEqual([6400, 13200, 22000]);
    // Four level-5 characters: low 2000, moderate 3000, high 4400.
    const r = rateEncounter([5, 5, 5, 5], [{ xp: 1100, cr: 4, count: 2 }, { xp: 450, cr: 2, count: 1 }]);
    expect(r).toMatchObject({ total: 2650, budget: { low: 2000, moderate: 3000, high: 4400 }, difficulty: 'moderate' });
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 1800, cr: 5, count: 2 }]).difficulty).toBe('high');
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 1100, cr: 4, count: 1 }]).difficulty).toBe('low');
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 5000, cr: 9, count: 1 }]).difficulty).toBe('beyond high');
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 100, cr: 0.5, count: 1 }]).difficulty).toBe('below low');
    // Mixed levels: each character brings their own level's budget.
    expect(rateEncounter([1, 3], []).budget).toEqual({ low: 200, moderate: 300, high: 500 });
  });

  it('warns about crowds, out-of-depth creatures and too many stat blocks', () => {
    const r = rateEncounter([2, 2], [{ xp: 10, cr: 0, count: 5 }, { xp: 450, cr: 3, count: 1 }, { xp: 50, cr: 0.25, count: 1 }, { xp: 25, cr: 0.125, count: 1 }]);
    expect(r.notes).toEqual([
      'More than two creatures per character: include fragile ones that drop quickly.',
      'A creature above the party level can take a character out in one action.',
      'Four different stat blocks are a lot to run at once.',
    ]);
  });

  it('rejects impossible parties and maps sizes to cells', () => {
    expect(() => rateEncounter([], [])).toThrow('party');
    expect(() => rateEncounter([21], [])).toThrow('level');
    expect(['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan', undefined].map(cellsForSize)).toEqual([1, 1, 1, 2, 3, 4, 1]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/table/encounter.ts
/** XP budget per character by level: [low, moderate, high] (SRD 5.2, Combat Encounters). */
export const BUDGET: Record<number, [number, number, number]> = {
  1: [50, 75, 100], 2: [100, 150, 200], 3: [150, 225, 400], 4: [250, 375, 500], 5: [500, 750, 1100],
  6: [600, 1000, 1400], 7: [750, 1300, 1700], 8: [1000, 1700, 2100], 9: [1300, 2000, 2600], 10: [1600, 2300, 3100],
  11: [1900, 2900, 4100], 12: [2200, 3700, 4700], 13: [2600, 4200, 5400], 14: [2900, 4900, 6200], 15: [3300, 5400, 7800],
  16: [3800, 6100, 9800], 17: [4500, 7200, 11700], 18: [5000, 8700, 14200], 19: [5500, 10700, 17200], 20: [6400, 13200, 22000],
};
export type Difficulty = 'below low' | 'low' | 'moderate' | 'high' | 'beyond high';
export interface MonsterGroup {
  xp: number;
  cr: number;
  count: number;
}
export interface Rating {
  total: number;
  budget: { low: number; moderate: number; high: number };
  difficulty: Difficulty;
  notes: string[];
}

const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

export function rateEncounter(levels: number[], monsters: MonsterGroup[]): Rating {
  if (!levels.length) throw new Error('Set up the party first (Assistant → Party).');
  const budget = { low: 0, moderate: 0, high: 0 };
  for (const level of levels) {
    const row = BUDGET[level];
    if (!row) throw new Error(`Character level ${level} must be between 1 and 20.`);
    budget.low += row[0];
    budget.moderate += row[1];
    budget.high += row[2];
  }
  const total = monsters.reduce((sum, m) => sum + m.xp * m.count, 0);
  // The band the total reaches: [low/2, low] low, (low, moderate] moderate, (moderate, high] high.
  const difficulty: Difficulty =
    total > budget.high ? 'beyond high'
    : total > budget.moderate ? 'high'
    : total > budget.low ? 'moderate'
    : total >= budget.low / 2 ? 'low'
    : 'below low';
  const notes: string[] = [];
  const creatures = monsters.reduce((n, m) => n + m.count, 0);
  if (creatures > levels.length * 2) notes.push('More than two creatures per character: include fragile ones that drop quickly.');
  const average = levels.reduce((a, b) => a + b, 0) / levels.length;
  if (monsters.some((m) => m.cr > average)) notes.push('A creature above the party level can take a character out in one action.');
  if (monsters.length > 3) notes.push(`${WORDS[monsters.length] ?? monsters.length} different stat blocks are a lot to run at once.`);
  return { total, budget, difficulty, notes };
}

export function cellsForSize(size: string | null | undefined): number {
  return ({ large: 2, huge: 3, gargantuan: 4 } as Record<string, number>)[size ?? ''] ?? 1;
}
```

An encounter that fits within a band's budget has that band's difficulty. Below half the low budget the card says `below low`: a speed bump.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): SRD 5.2 encounter budget and difficulty (plan 8c)"
```

---

### Task 2: Seeds, randomness and the name blocklist

**Files:**
- Create: `packages/ai/src/table/random.ts`, `packages/ai/src/table/seeds.ts`
- Test: `packages/ai/test/table.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
import * as Y from 'yjs';
import * as C from '@worldstack/core';
import { mulberry32, pick } from '../src/table/random.js';
import { BANNED_NAMES, drawSeeds, isOverusedName, worldFacts } from '../src/table/seeds.js';

describe('seeds', () => {
  it('draws repeatably from a seed and never repeats within one draw', () => {
    const a = pick(mulberry32(7), [1, 2, 3, 4, 5, 6], 3);
    expect(pick(mulberry32(7), [1, 2, 3, 4, 5, 6], 3)).toEqual(a);
    expect(new Set(a).size).toBe(3);
    expect(pick(mulberry32(1), [1, 2], 5)).toHaveLength(2);
  });

  it('collects facts from the world and mixes them with inspiration', () => {
    const index = new Y.Doc();
    C.initWorld(index, { name: 'Ashfall' });
    const place = C.addType(index, { name: 'Location', icon: 'map-pin', color: '#000000', fields: [] });
    const faction = C.addType(index, { name: 'Faction', icon: 'shield', color: '#000000', fields: [] });
    C.createEntity(index, place.id, 'Saltmarsh Docks');
    C.createEntity(index, faction.id, 'The Gilded Hand');
    const facts = worldFacts(index, () => true);
    expect(facts).toEqual(expect.arrayContaining(['Location: Saltmarsh Docks', 'Faction: The Gilded Hand']));
    const seeds = drawSeeds(mulberry32(3), facts);
    expect(seeds.facts.length).toBeGreaterThan(0);
    expect(seeds.facts.every((f) => facts.includes(f))).toBe(true);
    expect(seeds.inspiration).toHaveLength(2);
  });

  it('flags overused names', () => {
    expect(BANNED_NAMES.length).toBeGreaterThan(10);
    expect(isOverusedName('Elara Moonwhisper')).toBe(true);
    expect(isOverusedName('Odo Brask')).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/table/random.ts
/** Small seeded PRNG, so a draw can be repeated in tests. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Up to `n` distinct items in random order. */
export function pick<T>(rng: () => number, items: readonly T[], n: number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, n);
}
```

```ts
// packages/ai/src/table/seeds.ts
import type * as Y from 'yjs';
import * as C from '@worldstack/core';
import { pick } from './random.js';

const MOTIVES = [
  'repaying a debt they cannot afford', 'protecting a sibling who does not want protecting', 'proving a rival wrong in public',
  'hiding an injury from the people who depend on them', 'buying back something they sold in a weak moment', 'keeping a promise to the dead',
  'escaping a contract signed under a false name', 'winning the approval of someone who will never give it', 'collecting proof of a crime nobody believes happened',
  'getting home before a deadline only they know about', 'finding out who has been leaving them gifts', 'quietly changing sides',
];
const COMPLICATIONS = [
  'the ground is unstable and gives way under weight', 'a third party arrives halfway through with their own agenda', 'someone on the other side wants to surrender but cannot say so',
  'the light source is failing', 'an innocent bystander refuses to leave', 'the objective is moving', 'weather turns hard in the second round',
  'one enemy carries something the party needs intact', 'retreat routes are being cut off one by one', 'the noise will draw something worse',
  'the enemies are protecting something rather than attacking', 'a trusted ally is not where they should be',
];
const TWISTS = [
  'the leader is an impostor', 'the attackers were hired by someone the party trusts', 'the creatures are fleeing something, not hunting',
  'the reward is cursed', 'the victim staged the whole thing', 'two factions both think the party works for them',
  'what looks like treasure is a message', 'the fight was a distraction from a theft elsewhere', 'an old enemy is quietly helping',
  'the map is wrong on purpose', 'the creatures were once people', 'winning makes a local problem worse',
];
export const INSPIRATION = { motive: MOTIVES, complication: COMPLICATIONS, twist: TWISTS };

/** Names language models reach for again and again. */
export const BANNED_NAMES = [
  'Elara', 'Thorne', 'Kael', 'Lyra', 'Seraphina', 'Aria', 'Elias', 'Vex', 'Zephyr', 'Thalia', 'Aldric', 'Grimble',
  'Mira', 'Finn', 'Brom', 'Eldrin', 'Lirael', 'Varis', 'Sylas', 'Isolde', 'Kaelen', 'Nyx', 'Moonwhisper', 'Shadowmere',
];
export function isOverusedName(name: string): boolean {
  const words = name.toLowerCase().split(/[^a-z]+/);
  return BANNED_NAMES.some((b) => words.includes(b.toLowerCase()));
}

const FACT_TYPES = ['location', 'faction', 'event', 'item', 'deity', 'organization', 'region', 'city'];

/** Short "Type: Name" facts about places, factions, events and things in the world. */
export function worldFacts(index: Y.Doc, visible: (e: C.IndexEntry) => boolean): string[] {
  const types = new Map(C.listTypes(index).map((t) => [t.id, t.name]));
  return C.listEntries(index)
    .filter((e) => visible(e) && FACT_TYPES.includes((types.get(e.typeId) ?? '').toLowerCase()))
    .map((e) => `${types.get(e.typeId)}: ${e.name}`);
}

export interface Seeds {
  facts: string[];
  inspiration: string[];
}
export function drawSeeds(rng: () => number, facts: string[]): Seeds {
  const kinds = pick(rng, Object.keys(INSPIRATION) as (keyof typeof INSPIRATION)[], 2);
  return {
    facts: pick(rng, facts, 4),
    inspiration: kinds.map((k) => `${k}: ${pick(rng, INSPIRATION[k], 1)[0]}`),
  };
}
```

`Aria` and `Mira` are on the blocklist; the existing e2e test creates an entity named Aria, which is fine: the blocklist only rejects generated NPC names.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): seeded picks from world facts and inspiration tables"
```

---

### Task 3: Token placement

**Files:**
- Create: `packages/ai/src/table/place.ts`
- Test: `packages/ai/test/table.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
import { placeTokens } from '../src/table/place.js';

describe('placeTokens', () => {
  const grid = { kind: 'square' as const, size: 50, x: 0, y: 0, feet: 5 };

  it('places every creature on distinct grid cells inside the image, in the right third', () => {
    const tokens = placeTokens(grid, 1000, 600, [
      { label: 'Goblin', count: 3, cells: 1, statblock: 'srd-2024_goblin-warrior' },
      { label: 'Ogre', count: 1, cells: 2, statblock: 'srd-2024_ogre' },
    ], () => 'id');
    expect(tokens).toHaveLength(4);
    expect(tokens.map((t) => t.label)).toEqual(['Goblin 1', 'Goblin 2', 'Goblin 3', 'Ogre']);
    expect(new Set(tokens.map((t) => `${t.x},${t.y}`)).size).toBe(4);
    for (const t of tokens) {
      expect(t.x).toBeGreaterThanOrEqual(600);
      expect(t.x).toBeLessThanOrEqual(1000);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThanOrEqual(600);
    }
    expect(tokens[3]).toMatchObject({ cells: 2, ref: { kind: 'statblock', id: 'srd-2024_ogre' } });
  });

  it('works without a grid', () => {
    expect(placeTokens(null, 500, 500, [{ label: 'Wolf', count: 2, cells: 1, statblock: 'w' }], () => 'x')).toHaveLength(2);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/table/place.ts
import { snap, type BattleGrid, type BattleToken } from '@worldstack/core';

export interface Placement {
  label: string;
  count: number;
  cells: number;
  statblock: string;
}
const COLORS = ['#a3392f', '#8a6d2f', '#6b3fa3', '#2f7a7a'];

/** Lays creatures out in a loose block in the right third of the map; the GM drags them where they belong. */
export function placeTokens(grid: BattleGrid | null, width: number, height: number, groups: Placement[], newId: () => string): BattleToken[] {
  const step = grid?.size ?? Math.max(24, Math.min(width, height) / 20);
  const left = width * (2 / 3);
  const columns = Math.max(1, Math.floor((width - left) / (step * 1.5)));
  const out: BattleToken[] = [];
  const used = new Set<string>();
  let slot = 0;
  groups.forEach((g, gi) => {
    for (let n = 1; n <= g.count; n++) {
      let x = 0;
      let y = 0;
      do {
        const col = slot % columns;
        const row = Math.floor(slot / columns);
        slot++;
        [x, y] = snap(grid, left + step * (0.75 + col * 1.5), step * (0.75 + row * 1.5), g.cells);
        x = Math.min(Math.max(x, 0), width);
        y = Math.min(Math.max(y, 0), height);
      } while (used.has(`${x},${y}`) && slot < 10_000);
      used.add(`${x},${y}`);
      out.push({ id: newId(), label: g.count > 1 ? `${g.label} ${n}` : g.label, x, y, cells: g.cells, color: COLORS[gi % COLORS.length]!, ref: { kind: 'statblock', id: g.statblock } });
    }
  });
  return out;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): place generated creatures on a battle map"
```

---

### Task 4: Cards, history and party

**Files:**
- Create: `packages/ai/src/table/cards.ts`, `packages/ai/src/table/history.ts`, `packages/ai/src/table/party.ts`
- Test: `packages/ai/test/table.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { checkEncounterCard, checkNpcCard } from '../src/table/cards.js';
import { recentGenerated, recordGenerated, HISTORY_LIMIT } from '../src/table/history.js';
import { loadParty, partyLevels, saveParty } from '../src/table/party.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-table-'));
  dirs.push(dir);
  return WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
}
const npc = { name: 'Odo Brask', role: 'harbour clerk', look: 'ink to the elbows', voice: 'counts under his breath', want: 'a transfer inland', secret: 'forges manifests', stall: 'insists on paperwork for everything', links: [] };

describe('cards', () => {
  it('accepts complete cards and explains what is wrong with others', () => {
    expect(checkNpcCard(npc)).toEqual([]);
    expect(checkNpcCard({ ...npc, name: 'Elara Vane' })).toEqual(['name: "Elara Vane" is an overused name; choose something less common']);
    expect(checkNpcCard({ ...npc, want: '' })).toEqual(['want: required']);
    const enc = { title: 'Dock ambush', hook: 'h', monsters: [{ id: 'm', name: 'Thug', count: 3, role: 'r', tactics: 't' }], terrain: ['crates'], twist: 'x' };
    expect(checkEncounterCard(enc)).toEqual([]);
    expect(checkEncounterCard({ ...enc, monsters: [{ ...enc.monsters[0], count: 0 }] })).toEqual(['monsters[0].count: a whole number from 1 to 30']);
  });
});

describe('history and party', () => {
  it('keeps the latest generations up to the limit', async () => {
    const world = await store();
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) await recordGenerated(world, { kind: 'npc', name: `N${i}`, monsters: [], twist: '' });
    const recent = await recentGenerated(world, 3);
    expect(recent.map((r) => r.name)).toEqual([`N${HISTORY_LIMIT + 2}`, `N${HISTORY_LIMIT + 3}`, `N${HISTORY_LIMIT + 4}`]);
    expect((await world.listLocal('generated')).length).toBe(HISTORY_LIMIT);
    await world.close();
  });

  it('reads levels from a Level field and falls back to the stored level', async () => {
    const world = await store();
    const pc = C.addType(world.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Level', kind: 'number' }] });
    const a = await world.createEntity(pc.id, 'Ana');
    C.setField(world.index, a, pc.fields[0]!.id, 6);
    const b = await world.createEntity(pc.id, 'Bo');
    await saveParty(world, [{ entityId: C.entityMeta(a).id, level: 3 }, { entityId: C.entityMeta(b).id, level: 4 }]);
    expect(await loadParty(world)).toHaveLength(2);
    expect(await partyLevels(world)).toEqual([6, 4]);
    await world.close();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement cards**

```ts
// packages/ai/src/table/cards.ts
import { isOverusedName } from './seeds.js';
import type { Rating } from './encounter.js';

export interface NpcCard {
  name: string;
  role: string;
  look: string;
  voice: string;
  want: string;
  secret: string;
  /** How this NPC can hold the party's attention for a while. */
  stall: string;
  /** Names of existing entities this NPC is tied to. */
  links: string[];
}
export interface EncounterCard {
  title: string;
  hook: string;
  monsters: { id: string; name: string; count: number; role: string; tactics: string }[];
  terrain: string[];
  twist: string;
  /** Id of one of the GM's battle maps. */
  battlemap?: string;
  /** Added by the tool, not the model. */
  rating?: Rating;
}

const text = (v: unknown, max = 600) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const list = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every((x) => text(x, 200));

export function checkNpcCard(v: unknown): string[] {
  const c = (v ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ['name', 'role', 'look', 'voice', 'want', 'secret', 'stall']) if (!text(c[k])) out.push(`${k}: required`);
  if (!list(c.links ?? [], 10)) out.push('links: a list of entity names');
  if (text(c.name) && isOverusedName(c.name as string)) out.push(`name: "${c.name}" is an overused name; choose something less common`);
  return out;
}

export function checkEncounterCard(v: unknown): string[] {
  const c = (v ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ['title', 'hook', 'twist']) if (!text(c[k])) out.push(`${k}: required`);
  if (!list(c.terrain ?? [], 8)) out.push('terrain: a list of short features');
  if (c.battlemap !== undefined && !text(c.battlemap, 100)) out.push('battlemap: a battle map id from list_battlemaps');
  if (!Array.isArray(c.monsters) || !c.monsters.length || c.monsters.length > 6) out.push('monsters: 1 to 6 groups');
  else
    c.monsters.forEach((m: Record<string, unknown>, i) => {
      for (const k of ['id', 'name', 'role', 'tactics']) if (!text(m?.[k])) out.push(`monsters[${i}].${k}: required`);
      if (!Number.isInteger(m?.count) || (m.count as number) < 1 || (m.count as number) > 30) out.push(`monsters[${i}].count: a whole number from 1 to 30`);
    });
  return out;
}
```

- [ ] **Step 4: Implement history and party**

```ts
// packages/ai/src/table/history.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

export const HISTORY_LIMIT = 200;
export interface Generated {
  id: string;
  at: number;
  kind: 'npc' | 'encounter';
  name: string;
  monsters: string[];
  twist: string;
}

export async function recordGenerated(world: WorldStore, g: Omit<Generated, 'id' | 'at'>): Promise<void> {
  const row: Generated = { ...g, id: C.newId(), at: Date.now() };
  await world.putLocal('generated', row.id, row);
  const all = (await world.listLocal('generated')) as Generated[];
  for (const old of all.slice(0, Math.max(0, all.length - HISTORY_LIMIT))) await world.deleteLocal('generated', old.id);
}

/** The latest `n`, oldest first. */
export async function recentGenerated(world: WorldStore, n = 30): Promise<Generated[]> {
  return ((await world.listLocal('generated')) as Generated[]).slice(-n);
}
```

```ts
// packages/ai/src/table/party.ts
import * as C from '@worldstack/core';
import type { WorldStore } from '@worldstack/storage';

export interface PartyMember {
  entityId: string;
  /** Used when the character's type has no Level field or it is empty. */
  level: number;
}

export async function loadParty(world: WorldStore): Promise<PartyMember[]> {
  const [row] = (await world.listLocal('party')) as { members?: PartyMember[] }[];
  return (row?.members ?? []).filter((m) => C.getEntry(world.index, m.entityId));
}
export const saveParty = (world: WorldStore, members: PartyMember[]) => world.putLocal('party', 'party', { members });

/** Each member's level: the number in a field labelled Level (the latest dated value), else the stored level. */
export async function partyLevels(world: WorldStore): Promise<number[]> {
  const out: number[] = [];
  for (const m of await loadParty(world)) {
    const entry = C.getEntry(world.index, m.entityId)!;
    const field = C.getType(world.index, entry.typeId)?.fields.find((f) => f.kind === 'number' && f.label.trim().toLowerCase() === 'level');
    const value = field
      ? await world.withEntity(m.entityId, (doc) => {
          const v = C.getFieldValues(doc)[field.id];
          return C.isTimeline(v) ? v.timeline.at(-1)?.value : v;
        })
      : undefined;
    out.push(typeof value === 'number' && value >= 1 && value <= 20 ? Math.round(value) : m.level);
  }
  return out;
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): encounter and NPC cards, generation history, party levels"
```

---

### Task 5: Table tools and the Create request

**Files:**
- Create: `packages/ai/src/table/tools.ts`
- Modify: `packages/ai/src/index.ts`
- Test: `packages/ai/test/table.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
import { createRequest, tablePrompt, tableTools } from '../src/table/tools.js';
import { openRules } from '../src/rules/db.js';
import { importDocument, refreshDocuments } from '../src/rules/open5e.js';
import { fakeOpen5e } from './fixtures/open5e.js';

describe('table tools', () => {
  it('rates encounters from stat block XP, lists battle maps, and shows validated cards', async () => {
    const world = await store();
    const rules = await openRules(await nodePlatform.openDb(join(dirs[0]!, 'rules.sqlite')));
    await refreshDocuments(rules, fakeOpen5e());
    await importDocument(rules, fakeOpen5e(), 'srd-2024');
    await world.saveBattleMap({ id: 'b1', name: 'Docks', image: 'a'.repeat(64), tags: ['docks', 'night'], grid: null, tokens: [] });
    const cards: unknown[] = [];
    const tools = tableTools({ world, rules, levels: async () => [1, 1, 1, 1], onCard: (c) => void cards.push(c) });
    const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);

    const rating = JSON.parse(await run('rate_encounter', { monsters: [{ id: 'srd-2024_gray-ooze', count: 2 }] }));
    // Four level-1 characters: low 200, moderate 300. Two oozes at 100 XP fit the low budget.
    expect(rating).toMatchObject({ total: 200, difficulty: 'low' });
    await expect(run('rate_encounter', { monsters: [{ id: 'nope', count: 1 }] })).rejects.toThrow('nope');
    expect(JSON.parse(await run('list_battlemaps', { tags: ['docks'] }))).toEqual([{ id: 'b1', name: 'Docks', tags: ['docks', 'night'], grid: 'none' }]);
    expect(JSON.parse(await run('list_battlemaps', { tags: ['forest'] }))).toEqual([]);

    await expect(run('show_npc', { ...npc, name: 'Kael' })).rejects.toThrow('overused');
    await run('show_npc', npc);
    await run('show_encounter', { title: 'Ooze in the bilge', hook: 'h', twist: 't', terrain: [], battlemap: 'b1', monsters: [{ id: 'srd-2024_gray-ooze', name: 'Gray Ooze', count: 2, role: 'r', tactics: 't' }] });
    expect(cards).toHaveLength(2);
    expect((cards[1] as { rating: { difficulty: string } }).rating.difficulty).toBe('low');
    expect((await recentGenerated(world)).map((g) => g.name)).toEqual(['Odo Brask', 'Ooze in the bilge']);
    await rules.close();
    await world.close();
  });

  it('builds the Create request from seeds and history', () => {
    const text = createRequest('need a fight at the docks', { facts: ['Location: Docks'], inspiration: ['twist: the map is wrong on purpose'] },
      [{ id: '1', at: 1, kind: 'npc', name: 'Odo Brask', monsters: ['srd-2024_gray-ooze'], twist: 'x' }]);
    expect(text).toContain('need a fight at the docks');
    expect(text).toContain('Location: Docks');
    expect(text).toContain('Odo Brask');
    expect(text).toContain('srd-2024_gray-ooze');
    expect(tablePrompt([5, 5, 4])).toContain('3 characters, levels 5, 5, 4');
    expect(tablePrompt([])).toContain('no party');
  });
});
```

(`store()` creates the first temp dir, so `dirs[0]` is the world folder; any temp path works for `rules.sqlite`.)

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/table.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/table/tools.ts
import type { Db } from '@worldstack/storage';
import type { WorldStore } from '@worldstack/storage';
import { arg, schema, str } from '../args.js';
import type { Tool } from '../types.js';
import { checkEncounterCard, checkNpcCard, type EncounterCard, type NpcCard } from './cards.js';
import { rateEncounter, type MonsterGroup } from './encounter.js';
import { recordGenerated, type Generated } from './history.js';
import type { Seeds } from './seeds.js';

export type Card = ({ kind: 'npc' } & NpcCard) | ({ kind: 'encounter' } & EncounterCard);
export interface TableAccess {
  world: WorldStore;
  /** The rules database from 8b, when downloaded. */
  rules?: Db;
  levels(): Promise<number[]>;
  onCard(card: Card): void;
}

const NPC_SCHEMA = schema({
  name: str('Full name, uncommon and fitting the world'), role: str('What they do here'), look: str('One striking visual detail'),
  voice: str('How they talk or a mannerism'), want: str('What they want right now'), secret: str('What they hide'),
  stall: str('How they keep the party busy'), links: { type: 'array', items: { type: 'string' }, description: 'Names of related existing entities' },
}, ['name', 'role', 'look', 'voice', 'want', 'secret', 'stall']);
const GROUPS = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, count: { type: 'integer' } }, required: ['id', 'count'] } };

export function tableTools(a: TableAccess): Tool[] {
  async function groups(list: { id: string; count: number }[]): Promise<MonsterGroup[]> {
    if (!a.rules) throw new Error('Encounter math needs the D&D rules reference: ask the GM to download it under Assistant settings.');
    const out: MonsterGroup[] = [];
    for (const g of list) {
      const [row] = await a.rules.all<{ xp: number | null; cr: number | null }>(
        "SELECT e.xp, e.cr FROM entries e JOIN documents d ON d.key = e.document WHERE d.enabled = 1 AND e.kind = 'creature' AND e.id = ?", [g.id]);
      if (!row || row.xp === null) throw new Error(`${g.id} is not a creature in the enabled books. Use ids from find_monsters.`);
      out.push({ xp: row.xp, cr: row.cr ?? 0, count: g.count });
    }
    return out;
  }
  const rate = async (list: { id: string; count: number }[]) => rateEncounter(await a.levels(), await groups(list));

  return [
    {
      name: 'rate_encounter',
      description: "Encounter difficulty for the GM's party by the SRD 5.2 XP budget: total XP, the low/moderate/high budgets, the difficulty band and warnings. Use it to tune an encounter before showing it.",
      schema: schema({ monsters: GROUPS }, ['monsters']),
      async run(input) {
        return JSON.stringify(await rate(arg<{ id: string; count: number }[]>(input, 'monsters', 'array')));
      },
    },
    {
      name: 'list_battlemaps',
      description: "The GM's battle maps, optionally only those with all the given tags. Pick one that fits the scene for show_encounter.",
      schema: schema({ tags: { type: 'array', items: { type: 'string' } } }),
      async run(input) {
        const tags = (arg<string[]>(input, 'tags', 'array', true) ?? []).map((t) => String(t).toLowerCase());
        const maps = await a.world.listBattleMaps();
        return JSON.stringify(maps
          .filter((m) => tags.every((t) => m.tags.some((x) => x.toLowerCase() === t)))
          .map((m) => ({ id: m.id, name: m.name, tags: m.tags, grid: m.grid?.kind ?? 'none' })));
      },
    },
    {
      name: 'show_npc',
      description: 'Show the GM an NPC card. Call once per NPC, after reading the relevant world entries.',
      schema: NPC_SCHEMA,
      async run(input) {
        const problems = checkNpcCard(input);
        if (problems.length) throw new Error('Card not shown: ' + problems.join('; '));
        const card = { ...(input as NpcCard), links: (input as NpcCard).links ?? [] };
        await recordGenerated(a.world, { kind: 'npc', name: card.name, monsters: [], twist: card.secret });
        a.onCard({ kind: 'npc', ...card });
        return 'Shown to the GM.';
      },
    },
    {
      name: 'show_encounter',
      description: 'Show the GM an encounter card. Monster ids must come from find_monsters; rate it with rate_encounter first. Name a battle map id from list_battlemaps when one fits.',
      schema: schema({
        title: str('Short title'), hook: str('One line: why this happens here and now'), twist: str('One twist'),
        terrain: { type: 'array', items: { type: 'string' } }, battlemap: str('Battle map id'),
        monsters: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, count: { type: 'integer' }, role: { type: 'string' }, tactics: { type: 'string' } }, required: ['id', 'name', 'count', 'role', 'tactics'] } },
      }, ['title', 'hook', 'twist', 'monsters']),
      async run(input) {
        const problems = checkEncounterCard(input);
        if (problems.length) throw new Error('Card not shown: ' + problems.join('; '));
        const card = { ...(input as EncounterCard), terrain: (input as EncounterCard).terrain ?? [] };
        if (card.battlemap && !(await a.world.listBattleMaps()).some((m) => m.id === card.battlemap))
          throw new Error('No battle map with that id. Use list_battlemaps, or leave battlemap out.');
        card.rating = await rate(card.monsters);
        await recordGenerated(a.world, { kind: 'encounter', name: card.title, monsters: card.monsters.map((m) => m.id), twist: card.twist });
        a.onCard({ kind: 'encounter', ...card });
        return `Shown to the GM. Difficulty: ${card.rating.difficulty} (${card.rating.total} XP; moderate budget ${card.rating.budget.moderate}).`;
      },
    },
  ];
}

export function tablePrompt(levels: number[]): string {
  return [
    levels.length
      ? `The party: ${levels.length} characters, levels ${levels.join(', ')}.`
      : 'There is no party set up yet; if asked for encounter difficulty, tell the GM to set up the party under Assistant settings.',
    'Table assistant. When the GM asks for an encounter: read the place and situation (read_entity, timeline), call find_monsters with fitting filters and the excluded ids you are given, call rate_encounter and adjust until it matches the difficulty asked for (moderate if unsaid), call list_battlemaps and choose one that fits, then call show_encounter. Give each monster group a role and concrete tactics tied to the terrain.',
    'When the GM needs an NPC, for example to stall the party: read what is relevant, then call show_npc with a vivid, specific character woven into this world.',
    'When asked whether an encounter or item is fair: for encounters use rate_encounter and explain the numbers and the warnings; for items compare against 3 to 5 items of the same rarity from find_items and say clearly that this is judgement, not a rule.',
    'After showing a card, add at most two sentences. Never repeat the card in text.',
  ].join('\n');
}

/** The user message for Create mode: the request, this draw's seeds, and what to avoid. */
export function createRequest(request: string, seeds: Seeds, recent: Generated[]): string {
  return [
    request.trim(),
    '',
    'Weave in at least one of these facts from the world (read them first):',
    ...seeds.facts.map((f) => `- ${f}`),
    'Draw on this inspiration where it fits:',
    ...seeds.inspiration.map((i) => `- ${i}`),
    ...(recent.length
      ? [
          'Do not reuse these recent names, twists or monsters:',
          `- names: ${recent.map((r) => r.name).join(', ')}`,
          `- twists: ${recent.map((r) => r.twist).filter(Boolean).join(' | ')}`,
          `- monster ids (pass as exclude_ids): ${[...new Set(recent.flatMap((r) => r.monsters))].join(', ') || 'none'}`,
        ]
      : []),
  ].join('\n');
}
```

Export from `src/index.ts`:

```ts
export * from './table/encounter.js';
export * from './table/random.js';
export * from './table/seeds.js';
export * from './table/place.js';
export * from './table/cards.js';
export * from './table/history.js';
export * from './table/party.js';
export * from './table/tools.js';
```

- [ ] **Step 4: Run all `ai` tests and typecheck**

Run: `pnpm --filter @worldstack/ai test && pnpm --filter @worldstack/ai typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): table tools, prompt and Create requests"
```

---

### Task 6: Create mode, cards and party settings in the UI

**Files:**
- Create: `packages/ui/src/table.tsx`
- Modify: `packages/ui/src/assistant.tsx`, `packages/ui/src/workspace.tsx`, `packages/ui/src/style.css`

- [ ] **Step 1: `table.tsx`**

```tsx
// packages/ui/src/table.tsx
import { useEffect, useState } from 'react';
import * as C from '@worldstack/core';
import {
  cellsForSize, drawSeeds, loadParty, mulberry32, partyLevels, placeTokens, saveParty, tablePrompt, tableTools, worldFacts,
  type Card, type Extension, type PartyMember,
} from '@worldstack/ai';
import { rulesDb } from './rules.js';
import type { Context } from './workspace.js';

export function useTable(ctx: Context, onCard: (card: Card) => void): Extension {
  const [ext, setExt] = useState<Extension>({ tools: [], prompt: [] });
  const [version, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((v) => v + 1);
    window.addEventListener('worldstack-party', on);
    return () => window.removeEventListener('worldstack-party', on);
  }, []);
  useEffect(() => {
    ctx.run(async () => {
      const rules = await rulesDb(ctx);
      const levels = await partyLevels(ctx.world);
      setExt({
        tools: tableTools({ world: ctx.world, ...(rules && { rules }), levels: () => partyLevels(ctx.world), onCard: (c) => onCard(c) }),
        prompt: [tablePrompt(levels)],
      });
    });
  }, [ctx.world, version]);
  return ext;
}

export function seedsFor(ctx: Context) {
  const ids = new Set(ctx.entries.map((e) => e.id));
  return drawSeeds(mulberry32(crypto.getRandomValues(new Uint32Array(1))[0]!), worldFacts(ctx.world.index, (e) => ids.has(e.id)));
}

export function CardView({ ctx, card, reroll, placed }: {
  ctx: Context;
  card: Card;
  reroll: (nudge: string) => void;
  placed: (map: C.BattleMap) => void;
}) {
  const [nudge, setNudge] = useState('');
  const types = C.listTypes(ctx.world.index);
  const [type, setType] = useState(types.find((t) => t.name === 'Character')?.id ?? types[0]?.id ?? '');
  const keepNpc = (c: Extract<Card, { kind: 'npc' }>) => ctx.run(async () => {
    if (ctx.sync && !confirm('Players in this synced world will see this new entity. Secret entities arrive with Plan 9. Keep it anyway?')) return;
    const doc = await ctx.world.createEntity(type, c.name);
    const body = [`*${c.role}*`, `**Look.** ${c.look}`, `**Voice.** ${c.voice}`, `**Wants.** ${c.want}`, `**Secret.** ${c.secret}`, `**To stall the party.** ${c.stall}`,
      ...(c.links.length ? [`Linked to ${c.links.map((n) => `[[${n}]]`).join(', ')}.`] : [])].join('\n\n');
    const problems = C.applyEntityFile(C.mirrorContext(ctx.world.index), doc, undefined, { front: {}, body });
    ctx.visit(C.entityMeta(doc).id);
    if (problems.length) throw new Error(problems.join('; '));
  });
  const place = (c: Extract<Card, { kind: 'encounter' }>) => ctx.run(async () => {
    const map = (await ctx.world.listBattleMaps()).find((m) => m.id === c.battlemap);
    if (!map) throw new Error('That battle map no longer exists.');
    const bytes = await ctx.world.readAsset(map.image);
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const sizes = await sizesOf(ctx, c.monsters.map((m) => m.id));
      const tokens = placeTokens(map.grid, image.naturalWidth, image.naturalHeight,
        c.monsters.map((m) => ({ label: m.name, count: m.count, cells: cellsForSize(sizes.get(m.id)), statblock: m.id })), C.newId);
      const copy: C.BattleMap = { ...map, id: C.newId(), name: c.title.slice(0, 200), tags: [...new Set([...map.tags, 'encounter'])].slice(0, 20), tokens: [...map.tokens, ...tokens].slice(0, C.MAX_TOKENS) };
      await ctx.world.saveBattleMap(copy);
      placed(copy);
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  return (
    <article className={'card ' + card.kind}>
      {card.kind === 'npc' ? (
        <>
          <h3>{card.name}</h3>
          <p><i>{card.role}</i></p>
          <dl>
            <dt>Look</dt><dd>{card.look}</dd>
            <dt>Voice</dt><dd>{card.voice}</dd>
            <dt>Wants</dt><dd>{card.want}</dd>
            <dt>Secret</dt><dd>{card.secret}</dd>
            <dt>To stall the party</dt><dd>{card.stall}</dd>
          </dl>
        </>
      ) : (
        <>
          <h3>{card.title}</h3>
          <p>{card.hook}</p>
          <ul>{card.monsters.map((m) => <li key={m.id}><b>{m.count}× {m.name}</b> ({m.role}): {m.tactics}</li>)}</ul>
          {card.terrain.length > 0 && <p><b>Terrain.</b> {card.terrain.join('; ')}</p>}
          <p><b>Twist.</b> {card.twist}</p>
          {card.rating && (
            <p className={'rating ' + card.rating.difficulty.replace(' ', '-')}>
              {card.rating.difficulty} · {card.rating.total} XP (moderate {card.rating.budget.moderate}, high {card.rating.budget.high})
              {card.rating.notes.map((n) => <small key={n}><br />{n}</small>)}
            </p>
          )}
        </>
      )}
      <div className="row">
        {card.kind === 'npc' ? (
          <>
            <select aria-label="Keep as" value={type} onChange={(e) => setType(e.target.value)}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button className="primary" disabled={!ctx.can() || !type} onClick={() => keepNpc(card)}>Keep</button>
          </>
        ) : (
          <button className="primary" disabled={!card.battlemap} title={card.battlemap ? '' : 'No battle map fits; add one with matching tags'} onClick={() => place(card)}>
            Place on battle map
          </button>
        )}
        <input aria-label="Nudge" placeholder="Nudge: more sinister, fewer goblins…" value={nudge} onChange={(e) => setNudge(e.target.value)} />
        <button onClick={() => reroll(nudge)}>Reroll</button>
      </div>
    </article>
  );
}

async function sizesOf(ctx: Context, ids: string[]): Promise<Map<string, string | null>> {
  const db = await rulesDb(ctx);
  const out = new Map<string, string | null>();
  for (const id of ids) {
    const [row] = db ? await db.all<{ size: string | null }>('SELECT size FROM entries WHERE id = ?', [id]) : [];
    out.set(id, row?.size ?? null);
  }
  return out;
}

export function PartySettings({ ctx }: { ctx: Context }) {
  const [members, setMembers] = useState<PartyMember[]>([]);
  useEffect(() => ctx.run(async () => setMembers(await loadParty(ctx.world))), [ctx.world]);
  const save = (next: PartyMember[]) => {
    setMembers(next);
    ctx.run(async () => {
      await saveParty(ctx.world, next);
      window.dispatchEvent(new Event('worldstack-party'));
    });
  };
  const characters = ctx.entries.filter((e) => C.getType(ctx.world.index, e.typeId)?.name === 'Character');
  return (
    <fieldset>
      <legend>Party</legend>
      <p>Pick the player characters. A number field named Level on the character overrides the level here.</p>
      {characters.map((e) => {
        const m = members.find((x) => x.entityId === e.id);
        return (
          <div key={e.id} className="row">
            <label>
              <input type="checkbox" checked={!!m} onChange={(ev) => save(ev.target.checked ? [...members, { entityId: e.id, level: 1 }] : members.filter((x) => x.entityId !== e.id))} />
              {e.name}
            </label>
            {m && (
              <input type="number" min={1} max={20} aria-label={'Level of ' + e.name} value={m.level}
                onChange={(ev) => ev.target.valueAsNumber >= 1 && ev.target.valueAsNumber <= 20 && save(members.map((x) => (x === m ? { ...m, level: ev.target.valueAsNumber } : x)))} />
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
```

- [ ] **Step 2: Create mode and cards in `assistant.tsx`**

1. Extend `Line` with `{ kind: 'card'; card: Card; request: string }` (keep `text` optional for it).
2. Add a prop `onCardHost?: (show: (card: Card) => void) => void` is unnecessary: instead, let `Assistant` own cards. Accept a new prop `table?: (onCard: (c: Card) => void) => Extension` — simpler: make `Assistant` call `useTable(ctx, (card) => setLines((l) => [...l, { kind: 'card', card, request: lastRequest.current }]))` itself and merge it with `extend`:

```tsx
  const lastRequest = useRef('');
  const table = useTable(ctx, (card) => setLines((l) => [...l, { kind: 'card', card, request: lastRequest.current, text: '' }]));
  const all: Extension = { tools: [...(extend?.tools ?? []), ...table.tools], prompt: [...(extend?.prompt ?? []), ...table.prompt] };
```

Use `all` wherever `extend` was used in `send` and `openRule`.
3. Change `send(text)` to `send(text, mode: 'ask' | 'create' = 'ask')`. In create mode:

```tsx
    lastRequest.current = text;
    const content = mode === 'create'
      ? createRequest(text, seedsFor(ctx), await recentGenerated(world))
      : text;
```

Because this awaits, move the message construction into the `run(async () => …)` body. Use `settings.creative` and `task: 'creative'` in create mode, `settings.precise` and `'precise'` otherwise. Show the user's own `text` in the log, not the expanded `content`.
4. Render cards in the log:

```tsx
{l.kind === 'card'
  ? <CardView ctx={ctx} card={l.card} placed={placed} reroll={(nudge) => send(`${l.request}\nMake a different one from "${l.card.kind === 'npc' ? l.card.name : l.card.title}".${nudge ? ' ' + nudge : ''}`, 'create')} />
  : …existing paragraph…}
```

The `filter((l) => l.text)` on the log must keep card lines: filter with `l.kind === 'card' || l.text`.
5. Buttons: replace the single Send button with `Ask` (submit, Enter) and `Create` (`type="button"`, also Ctrl+Enter in the textarea's `onKeyDown`).
6. `placed` comes from a new `Assistant` prop `placed?: (map: C.BattleMap) => void`.
7. Render `<PartySettings ctx={ctx} />` in `AssistantSettings`, before the MCP section.

- [ ] **Step 3: Battle map hand-off in `workspace.tsx`**

Pass to `<Assistant>`:

```tsx
placed={(map) => {
  setBattles((list) => [...list, map].sort((a, b) => a.name.localeCompare(b.name)));
  setBattle(map.id);
  hideDrawer();
}}
```

The MCP server gets the table tools too only if you want external AI apps to generate cards; cards have no UI there, so leave `useMcp(ctx, rules)` unchanged.

- [ ] **Step 4: Styles** (append)

```css
.assistant .card { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; background: var(--bg); }
.assistant .card h3 { margin: 0 0 4px; font-family: 'Cinzel Variable', serif; }
.assistant .card dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; margin: 6px 0; }
.assistant .card dt { font-weight: 600; }
.assistant .card dd { margin: 0; }
.assistant .card .row { flex-wrap: wrap; gap: 6px; }
.assistant .card input[aria-label='Nudge'] { flex: 1; min-width: 10em; }
.assistant .rating { font-size: 13px; }
.assistant .rating.beyond-high, .assistant .rating.high { color: #a3392f; }
```

- [ ] **Step 5: Typecheck and manual check**

Run: `pnpm typecheck`, then run the desktop app. Set up the party (four characters, level 3). Add a battle map tagged `docks`. Type "The party went to the docks unexpectedly, I need a fight" and press **Create**: confirm tool lines (find_monsters, rate_encounter, list_battlemaps), then an encounter card with a difficulty line. Press **Place on battle map** and confirm the battle map opens with the creatures placed. Press **Reroll** twice and confirm different monsters and a different twist. Ask "I need someone to stall them" with **Create** and confirm an NPC card; **Keep** it and confirm the entity opens.

- [ ] **Step 6: Commit**

```bash
git add packages/ui
git commit -m "feat(ui): Create mode with encounter and NPC cards, party settings"
```

---

### Task 7: End-to-end test and docs

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`, `apps/desktop/README.md`, `docs/HANDOFF.md`

- [ ] **Step 1: Steps** (after the 8b steps; the fake provider and `sse()` helper come from 8a)

```ts
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'n1', function: { name: 'show_npc', arguments: JSON.stringify({ name: 'Odo Brask', role: 'harbour clerk', look: 'ink to the elbows', voice: 'counts under his breath', want: 'a transfer inland', secret: 'forges manifests', stall: 'demands paperwork' }) } }] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'He can hold them for a while.' }, finish_reason: 'stop' }] }),
    ];
    await page.getByLabel('Ask the assistant').fill('I need someone to stall them');
    await click('Create');
    await expect(page.locator('.assistant .card h3')).toHaveText('Odo Brask');
    page.once('dialog', (d) => d.accept());
    await click('Keep');
    await expect(page.getByLabel('Entity title')).toHaveValue('Odo Brask');
```

The `dialog` handler covers the synced-world confirmation only if the test world is synced; in a local world no dialog appears and the handler is unused.

- [ ] **Step 2: Run**

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: PASS.

- [ ] **Step 3: README** (append to the Assistant section)

```markdown
### At the table

Set up the party under **Assistant → Party** (characters and levels; a number field named Level on the character is used when present). Type what you need and press **Create** (Ctrl+Enter) instead of **Ask**:

- "The party went somewhere I didn't expect, I need a fight." The assistant reads the place, picks monsters from your enabled rules books, balances them against the party with the SRD 5.2 XP budget, and shows an encounter card with tactics, terrain, a twist and its difficulty. **Place on battle map** copies the battle map it chose (tag your battle maps so it can pick) with the creatures placed as tokens linked to their stat blocks.
- "I need something to stall them." You get an NPC card with a look, a voice, a want, a secret and a way to keep the party busy. **Keep** saves it as an entity (visible to players in a synced world until secrets arrive).
- "Is this encounter fair?" and "Is this item too strong?" get the budget numbers and warnings, or a comparison with items of the same rarity.

Every result is built around random facts from your world and an inspiration prompt drawn by the app, and avoids the names, monsters and twists of your last 30 results. **Reroll** draws again; type a nudge first to steer it.
```

- [ ] **Step 4: HANDOFF** — mark 8c implemented, update test counts. Run `graphify update .` if installed.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop docs/HANDOFF.md
git commit -m "test(desktop): table assistant end to end; docs (plan 8c)"
```

---

## Self-review notes

- Spec coverage (8c): quick-ask with Ctrl+Space (8a) plus Create mode — Task 6; encounter cards with stat blocks, tactics, terrain, twist and battle map — Tasks 3, 5, 6; NPC cards — Tasks 4–6; computed difficulty and model commentary — Tasks 1, 5; item fairness by comparison — Task 5 prompt with 8b `find_items`; variety (code-drawn seeds, history, exclusions, name blocklist, Reroll with nudge) — Tasks 2, 4, 5, 6; party — Task 4, 6.
- Recorded deviations: kept NPCs are public until Plan 9; encounters are saved as battle map copies, not entities; no temperature on Anthropic (variety comes from seeds).
- Difficulty bands: `[low/2, low]` low, `(low, moderate]` moderate, `(moderate, high]` high, above high `beyond high`.
- Names used across tasks: `BUDGET`, `rateEncounter`, `cellsForSize`, `mulberry32`, `pick`, `INSPIRATION`, `BANNED_NAMES`, `isOverusedName`, `worldFacts`, `drawSeeds`, `placeTokens`, `NpcCard`, `EncounterCard`, `checkNpcCard`, `checkEncounterCard`, `recordGenerated`, `recentGenerated`, `HISTORY_LIMIT`, `loadParty`, `saveParty`, `partyLevels`, `tableTools`, `tablePrompt`, `createRequest`, `Card`, `useTable`, `seedsFor`, `CardView`, `PartySettings`.
