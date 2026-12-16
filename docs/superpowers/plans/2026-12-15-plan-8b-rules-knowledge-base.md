# Plan 8b — Rules knowledge base Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Download Open5e's open-licensed 5e content once into a local SQLite file shared by all worlds, let the GM switch books on and off, and give the assistant exact rules tools whose answers cite their source.

**Architecture:** `packages/ai/src/rules/` holds the schema, the importer, the statblock formatter, attribution text and the tools; it talks to SQLite through the existing storage `Db` port. The desktop gets a fixed app-data path for `rules.sqlite` in its storage command and a fetch command allowed only to `api.open5e.com/v2/`. The UI adds a Rules section to the Assistant settings, passes the rules tools to the assistant through the `Extension` hook from 8a, and renders citations as chips that open the source text.

**Tech Stack:** TypeScript, SQLite FTS5, Vitest, React 19, Tauri 2 (Rust `reqwest`).

**Depends on:** Plan 8a (merged first).

---

## Facts about Open5e (checked 2026-12-15)

- API v2 at `https://api.open5e.com/v2/`. Pages are `{count, next, previous, results}`; `next` is an absolute URL that keeps the query. Filter one book with `?document__key=<key>`.
- 24 documents. Each has `key`, `name`, `display_name`, `gamesystem {key}`, `publisher {name, key}`, `licenses [{name, key}]`, `permalink`. Game systems: `5e-2014`, `5e-2024`, `a5e`.
- `srd-2014` is "System Reference Document 5.1" (CC-BY 4.0 and OGL 1.0a). `srd-2024` is "System Reference Document 5.2" (CC-BY 4.0). Most others are OGL 1.0a third-party books (Kobold Press, EN Publishing, Green Ronin).
- Content endpoints used here: `creatures` (3541; srd-2024 has 331), `spells`, `items`, `magicitems`, `conditions`, `rules` (296), `feats`.
- Creature fields used: `key`, `name`, `document {key}`, `type {name, key}`, `size {name, key}`, `challenge_rating` (float), `experience_points`, `armor_class`, `armor_detail`, `hit_points`, `hit_dice`, `speed_all`, `ability_scores`, `modifiers`, `saving_throws`, `skill_bonuses`, `passive_perception`, `resistances_and_immunities` (`*_display` strings), `darkvision_range`/`blindsight_range`/`tremorsense_range`/`truesight_range`, `languages {as_string}`, `alignment`, `traits [{name, desc}]`, `actions [{name, desc, action_type, legendary_action_cost, usage_limits}]`, `environments [{name, key}]`.
- `rules` entries carry `document` as a plain string, not an object. Conditions carry text in `descriptions [{desc}]`. Magic items carry `rarity {key, name, rank}` and `requires_attunement`.
- The largest page size was not verified; this plan uses `limit=200` and follows `next`.

## Decisions

- **One file, `rules.sqlite`, in the app's local data folder** (`<app_local_data_dir>/rules/`), opened through the storage command under the key `app/rules.sqlite`. Not synced, not per world.
- **Default:** only `srd-2024` is enabled after the first download. Every other book is off until the GM turns it on.
- **The importer replaces a book in one transaction** after all its pages arrived, so a failed download leaves the previous copy intact.
- **Citations:** tools return `cite: "<short> · <name>"` and the entry id. The prompt asks the model to cite as Markdown links `[SRD 5.2 · Grappling](rule:<id>)`; the UI renders those as chips.
- **Attribution:** the CC-BY 4.0 notices for SRD 5.1 and 5.2 are shown in the Rules settings and in the source viewer. OGL 1.0a books show name, publisher, license and permalink. Have the OGL handling reviewed before a public release: OGL 1.0a expects its license text and each book's Section 15 notice to accompany the content.
- **Search** uses OR of the query words ranked by BM25 with the name column weighted ×5, so oddly phrased questions still find the rule.

## File structure

| File | Responsibility |
|---|---|
| Create `packages/ai/src/rules/db.ts` | Schema, `openRules`, document list helpers |
| Create `packages/ai/src/rules/open5e.ts` | Row mapping and `importDocument`, `refreshDocuments` |
| Create `packages/ai/src/rules/statblock.ts` | Plain-text statblocks and entry text |
| Create `packages/ai/src/rules/attribution.ts` | Short names, citations, attribution text |
| Create `packages/ai/src/rules/tools.ts` | `search_rules`, `get_rule`, `get_statblock`, `find_monsters`, `find_items`, prompt text |
| Modify `packages/ai/src/types.ts`, `index.ts` | `RulesPort` |
| Create `packages/ai/test/rules.test.ts`, `packages/ai/test/fixtures/open5e.ts` | Tests and fixtures |
| Modify `apps/desktop/src-tauri/src/storage.rs`, `main.rs`; create `open5e.rs` | App-data path, Open5e fetch |
| Modify `apps/desktop/src/main.tsx`, `packages/ui/src/index.tsx`, `workspace.tsx` | `rules` port |
| Create `packages/ui/src/rules.tsx`; modify `assistant.tsx`, `style.css` | Settings, extension hook, citation chips, source viewer |
| Modify `apps/desktop/test/editor.spec.ts`, `apps/desktop/README.md`, `docs/HANDOFF.md` | Tests and docs |

---

### Task 1: Rules database

**Files:**
- Create: `packages/ai/src/rules/db.ts`
- Modify: `packages/ai/src/types.ts`
- Test: `packages/ai/test/rules.test.ts`

- [ ] **Step 1: Port type** — append to `packages/ai/src/types.ts`:

```ts
import type { Db } from '@worldstack/storage';
/** Implemented by the desktop shell: the shared rules database and GETs to https://api.open5e.com/v2/<path>. */
export interface RulesPort {
  open(): Promise<Db>;
  fetch(path: string): Promise<string>;
}
```

(Move the import to the top of the file.)

- [ ] **Step 2: Write the failing test**

```ts
// packages/ai/test/rules.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodePlatform } from '@worldstack/storage/node';
import { listDocuments, openRules, setEnabled } from '../src/rules/db.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
export async function rulesDb() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-rules-'));
  dirs.push(dir);
  return openRules(await nodePlatform.openDb(join(dir, 'rules.sqlite')));
}

describe('rules database', () => {
  it('creates its tables once and remembers enabled books', async () => {
    const db = await rulesDb();
    await openRules(db);
    await db.run(
      `INSERT INTO documents (key, name, short, gamesystem, publisher, licenses, permalink, enabled) VALUES ('srd-2024','SRD 5.2','SRD 5.2','5e-2024','Wizards of the Coast','CC-BY 4.0','https://x',0)`,
    );
    await setEnabled(db, 'srd-2024', true);
    expect((await listDocuments(db))[0]).toMatchObject({ key: 'srd-2024', enabled: true, fetched: null });
    await db.close();
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 4: Implement**

```ts
// packages/ai/src/rules/db.ts
import type { Db } from '@worldstack/storage';

export const RULES_VERSION = 1;
const SCHEMA = `
CREATE TABLE documents (key TEXT PRIMARY KEY, name TEXT NOT NULL, short TEXT NOT NULL, gamesystem TEXT NOT NULL,
  publisher TEXT NOT NULL, licenses TEXT NOT NULL, permalink TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, fetched INTEGER);
CREATE TABLE entries (id TEXT PRIMARY KEY, document TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
  cr REAL, xp INTEGER, type TEXT, size TEXT, environments TEXT, rarity TEXT, category TEXT, json TEXT NOT NULL);
CREATE INDEX entries_document ON entries (document);
CREATE INDEX entries_kind_cr ON entries (kind, cr);
CREATE VIRTUAL TABLE rules_search USING fts5(id UNINDEXED, name, body, tokenize = 'unicode61 remove_diacritics 2');
`;

export interface RulesDocument {
  key: string;
  name: string;
  short: string;
  gamesystem: string;
  publisher: string;
  licenses: string;
  permalink: string;
  enabled: boolean;
  fetched: number | null;
}

/** Creates the schema on first open. A file from a newer schema is rebuilt: it only holds downloaded data. */
export async function openRules(db: Db): Promise<Db> {
  const [row] = await db.all<{ user_version: number }>('PRAGMA user_version');
  const version = row?.user_version ?? 0;
  if (version === RULES_VERSION) return db;
  await db.exec('BEGIN');
  try {
    if (version !== 0) await db.exec('DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS entries; DROP TABLE IF EXISTS rules_search;');
    await db.exec(SCHEMA);
    await db.exec(`PRAGMA user_version = ${RULES_VERSION}`);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
  return db;
}

export async function listDocuments(db: Db): Promise<RulesDocument[]> {
  const rows = await db.all<Omit<RulesDocument, 'enabled'> & { enabled: number }>('SELECT * FROM documents ORDER BY gamesystem DESC, name');
  return rows.map((r) => ({ ...r, enabled: r.enabled === 1, fetched: r.fetched ?? null }));
}

export async function setEnabled(db: Db, key: string, on: boolean): Promise<void> {
  await db.run('UPDATE documents SET enabled = ? WHERE key = ?', [on ? 1 : 0, key]);
}
```

If `db.exec` cannot run several statements in one call on the desktop, split `SCHEMA` on `;` and run each.

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): rules database schema (plan 8b)"
```

---

### Task 2: Attribution, citations and statblocks

**Files:**
- Create: `packages/ai/src/rules/attribution.ts`, `packages/ai/src/rules/statblock.ts`
- Create: `packages/ai/test/fixtures/open5e.ts`
- Test: `packages/ai/test/rules.test.ts`

- [ ] **Step 1: Fixtures**

```ts
// packages/ai/test/fixtures/open5e.ts
const srd24 = { key: 'srd-2024', name: 'System Reference Document 5.2', gamesystem: { key: '5e-2024' } };
const tob = { key: 'tob', name: 'Tome of Beasts', gamesystem: { key: '5e-2014' } };

export const documents = [
  { key: 'srd-2024', name: 'System Reference Document 5.2', display_name: '5e 2024 Rules', gamesystem: { key: '5e-2024', name: '5th Edition 2024' },
    publisher: { key: 'wizards-of-the-coast', name: 'Wizards of the Coast' }, licenses: [{ key: 'cc-by-40', name: 'CC-BY 4.0' }],
    permalink: 'https://dnd.wizards.com/resources/systems-reference-document' },
  { key: 'tob', name: 'Tome of Beasts', display_name: 'Tome of Beasts', gamesystem: { key: '5e-2014', name: '5th Edition 2014' },
    publisher: { key: 'kobold-press', name: 'Kobold Press' }, licenses: [{ key: 'ogl10a', name: 'OGL 1.0a' }],
    permalink: 'https://koboldpress.com/tome-of-beasts/' },
];

export const ooze = {
  key: 'srd-2024_gray-ooze', name: 'Gray Ooze', document: srd24, type: { key: 'ooze', name: 'Ooze' }, size: { key: 'medium', name: 'Medium' },
  challenge_rating: 0.5, experience_points: 100, alignment: 'unaligned', armor_class: 9, armor_detail: 'natural armor',
  hit_points: 22, hit_dice: '3d8 + 9', speed_all: { unit: 'feet', walk: 10, climb: 10, swim: 0, fly: 0, burrow: 0, hover: false },
  ability_scores: { strength: 12, dexterity: 6, constitution: 16, intelligence: 1, wisdom: 6, charisma: 2 },
  modifiers: { strength: 1, dexterity: -2, constitution: 3, intelligence: -5, wisdom: -2, charisma: -4 },
  skill_bonuses: { stealth: 2 }, passive_perception: 8,
  resistances_and_immunities: { damage_resistances_display: 'acid, cold, fire', damage_immunities_display: '', damage_vulnerabilities_display: '', condition_immunities_display: '' },
  blindsight_range: 60, darkvision_range: null, tremorsense_range: null, truesight_range: null,
  languages: { as_string: '' }, environments: [{ key: 'underdark', name: 'Underdark' }],
  traits: [{ name: 'Amorphous', desc: 'The ooze can move through a space as narrow as 1 inch.' }],
  actions: [{ name: 'Pseudopod', desc: 'Melee Attack Roll: +3, reach 5 ft. Hit: 10 (2d8 + 1) Acid damage.', action_type: 'ACTION', legendary_action_cost: null, usage_limits: null }],
};
export const drake = {
  ...ooze, key: 'tob_ash-drake', name: 'Ash Drake', document: tob, type: { key: 'dragon', name: 'Dragon' }, size: { key: 'small', name: 'Small' },
  challenge_rating: 4, experience_points: 1100, environments: [{ key: 'mountain', name: 'Mountain' }], traits: [],
  actions: [{ name: 'Ash Breath', desc: 'Recharge 6.', action_type: 'ACTION', legendary_action_cost: null, usage_limits: { type: 'RECHARGE_ON_ROLL', param: 6 } }],
};
export const goblin = { ...ooze, key: 'srd-2024_goblin-warrior', name: 'Goblin Warrior', type: { key: 'fey', name: 'Fey' }, size: { key: 'small', name: 'Small' },
  challenge_rating: 0.25, experience_points: 50, environments: [{ key: 'forest', name: 'Forest' }] };
export const grappling = { key: 'srd-2024_grappling', name: 'Grappling', document: 'srd-2024', desc: 'When you grapple a creature, the target has the Grappled condition.' };
export const grappled = { key: 'srd-2024_grappled', name: 'Grappled', document: srd24, descriptions: [{ desc: "A Grappled creature's Speed is 0." }] };
export const cloak = { key: 'srd-2024_cloak-of-elvenkind', name: 'Cloak of Elvenkind', document: srd24, category: { key: 'wondrous-item', name: 'Wondrous Item' },
  rarity: { key: 'uncommon', name: 'Uncommon', rank: 2 }, requires_attunement: true, desc: 'While you wear this cloak, Wisdom (Perception) checks made to see you have Disadvantage.' };

const page = (results: unknown[], next: string | null = null) => JSON.stringify({ count: results.length, next, previous: null, results });

/** A fake Open5e: answers the paths the importer asks for. */
export function fakeOpen5e(log: string[] = []) {
  return async (path: string): Promise<string> => {
    log.push(path);
    if (path.startsWith('documents/')) return page(documents);
    const [endpoint, query] = path.split('/?');
    const key = new URLSearchParams(query).get('document__key');
    const pageNo = new URLSearchParams(query).get('page');
    const content: Record<string, unknown[]> = {
      creatures: key === 'tob' ? [drake] : pageNo === '2' ? [goblin] : [ooze],
      rules: key === 'srd-2024' ? [grappling] : [],
      conditions: key === 'srd-2024' ? [grappled] : [],
      magicitems: key === 'srd-2024' ? [cloak] : [],
    };
    const next = endpoint === 'creatures' && key === 'srd-2024' && !pageNo
      ? `https://api.open5e.com/v2/creatures/?document__key=srd-2024&format=json&limit=200&page=2` : null;
    return page(content[endpoint!] ?? [], next);
  };
}
```

- [ ] **Step 2: Write the failing tests** (append to `rules.test.ts`)

```ts
import { attribution, citation, crText } from '../src/rules/attribution.js';
import { entryText, statblockText } from '../src/rules/statblock.js';
import { drake, grappled, ooze } from './fixtures/open5e.js';

describe('text', () => {
  it('formats challenge ratings, citations and attributions', () => {
    expect([0, 0.125, 0.25, 0.5, 1, 17].map(crText)).toEqual(['0', '1/8', '1/4', '1/2', '1', '17']);
    expect(citation('srd-2024', 'System Reference Document 5.2', 'Grappling')).toBe('SRD 5.2 · Grappling');
    expect(citation('tob', 'Tome of Beasts', 'Ash Drake')).toBe('Tome of Beasts · Ash Drake');
    expect(attribution({ key: 'srd-2024', name: 'System Reference Document 5.2', publisher: 'Wizards of the Coast', licenses: 'CC-BY 4.0', permalink: 'https://x' }))
      .toContain('Creative Commons Attribution 4.0');
    expect(attribution({ key: 'tob', name: 'Tome of Beasts', publisher: 'Kobold Press', licenses: 'OGL 1.0a', permalink: 'https://k' }))
      .toBe('Tome of Beasts by Kobold Press. Open Game License 1.0a content. https://k');
  });

  it('writes a readable statblock', () => {
    const text = statblockText(ooze);
    for (const part of ['Gray Ooze', 'Medium Ooze, unaligned', 'AC 9 (natural armor)', 'HP 22 (3d8 + 9)', 'Speed 10 ft., climb 10 ft.',
      'STR 12 (+1)', 'DEX 6 (−2)', 'Skills Stealth +2', 'Resistances acid, cold, fire', 'Senses blindsight 60 ft., passive Perception 8',
      'CR 1/2 (100 XP)', 'Amorphous.', 'Actions', 'Pseudopod.'])
      expect(text).toContain(part);
    expect(statblockText(drake)).toContain('Ash Breath (Recharge 6).');
    expect(entryText('condition', grappled)).toBe("A Grappled creature's Speed is 0.");
  });
});
```

- [ ] **Step 3: Run to verify they fail**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 4: Implement attribution**

```ts
// packages/ai/src/rules/attribution.ts
const SHORT: Record<string, string> = { 'srd-2014': 'SRD 5.1', 'srd-2024': 'SRD 5.2' };
export const shortName = (key: string, name: string) => SHORT[key] ?? name;
export const citation = (key: string, name: string, entry: string) => `${shortName(key, name)} · ${entry}`;

const FRACTIONS: Record<number, string> = { 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' };
export const crText = (cr: number) => FRACTIONS[cr] ?? String(cr);

// Attribution statements the SRD licences ask for. Check them against the SRD PDFs before release.
const CC_BY: Record<string, string> = {
  'srd-2014':
    'This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.',
  'srd-2024':
    'This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.',
};

export function attribution(d: { key: string; name: string; publisher: string; licenses: string; permalink: string }): string {
  if (CC_BY[d.key]) return CC_BY[d.key]!;
  const licence = /OGL/i.test(d.licenses) ? 'Open Game License 1.0a content' : `Licensed under ${d.licenses}`;
  return `${d.name} by ${d.publisher}. ${licence}. ${d.permalink}`;
}
```

- [ ] **Step 5: Implement statblocks**

```ts
// packages/ai/src/rules/statblock.ts
import { crText } from './attribution.js';

type O = Record<string, any>;
const ABILITIES = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'] as const;
const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);
const title = (s: string) => s.replace(/(^|[-_ ])(\w)/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
const SECTIONS: [string, string][] = [['ACTION', 'Actions'], ['BONUS_ACTION', 'Bonus Actions'], ['REACTION', 'Reactions'], ['LEGENDARY_ACTION', 'Legendary Actions']];

function speed(s: O | undefined): string {
  if (!s) return '';
  const parts = [`${s.walk ?? 0} ft.`];
  for (const k of ['burrow', 'climb', 'fly', 'swim']) if (s[k]) parts.push(`${k} ${s[k]} ft.${k === 'fly' && s.hover ? ' (hover)' : ''}`);
  return parts.join(', ');
}
function usage(a: O): string {
  const u = a.usage_limits;
  if (!u) return '';
  if (u.type === 'RECHARGE_ON_ROLL') return ` (Recharge ${u.param}${u.param < 6 ? '–6' : ''})`;
  if (u.type === 'PER_DAY') return ` (${u.param}/Day)`;
  return '';
}

export function statblockText(c: O): string {
  const lines = [
    c.name,
    `${c.size?.name ?? ''} ${c.type?.name ?? ''}${c.alignment ? ', ' + c.alignment : ''}`.trim(),
    `AC ${c.armor_class}${c.armor_detail ? ` (${c.armor_detail})` : ''} · HP ${c.hit_points}${c.hit_dice ? ` (${c.hit_dice})` : ''} · Speed ${speed(c.speed_all)}`,
    ABILITIES.map((a) => `${a.slice(0, 3).toUpperCase()} ${c.ability_scores?.[a] ?? '?'} (${signed(c.modifiers?.[a] ?? 0)})`).join('  '),
  ];
  const skills = Object.entries(c.skill_bonuses ?? {}).map(([k, v]) => `${title(k)} ${signed(v as number)}`);
  if (skills.length) lines.push('Skills ' + skills.join(', '));
  const r = c.resistances_and_immunities ?? {};
  for (const [label, key] of [['Vulnerabilities', 'damage_vulnerabilities_display'], ['Resistances', 'damage_resistances_display'], ['Immunities', 'damage_immunities_display'], ['Condition immunities', 'condition_immunities_display']])
    if (r[key!]) lines.push(`${label} ${r[key!]}`);
  const senses = ['blindsight', 'darkvision', 'tremorsense', 'truesight'].flatMap((s) => (c[`${s}_range`] ? [`${s} ${c[`${s}_range`]} ft.`] : []));
  lines.push(`Senses ${[...senses, `passive Perception ${c.passive_perception}`].join(', ')}`);
  if (c.languages?.as_string) lines.push(`Languages ${c.languages.as_string}`);
  lines.push(`CR ${crText(c.challenge_rating)} (${c.experience_points} XP)`);
  for (const t of c.traits ?? []) lines.push(`${t.name}. ${t.desc}`);
  for (const [type, heading] of SECTIONS) {
    const list = (c.actions ?? []).filter((a: O) => (a.action_type ?? 'ACTION') === type);
    if (!list.length) continue;
    lines.push('', heading);
    for (const a of list) lines.push(`${a.name}${usage(a)}${a.legendary_action_cost > 1 ? ` (Costs ${a.legendary_action_cost} Actions)` : ''}. ${a.desc}`);
  }
  return lines.join('\n');
}

/** Plain text of any entry kind, for get_rule and the search index. */
export function entryText(kind: string, o: O): string {
  switch (kind) {
    case 'creature':
      return statblockText(o);
    case 'condition':
      return (o.descriptions ?? []).map((d: O) => d.desc).join('\n\n');
    case 'spell':
      return [
        `Level ${o.level} ${o.school?.name ?? ''} · ${o.casting_time} · ${o.range_text ?? ''} · ${o.duration}${o.concentration ? ' (concentration)' : ''}${o.ritual ? ' · ritual' : ''}`,
        o.desc,
        o.higher_level ? `At higher levels. ${o.higher_level}` : '',
      ].filter(Boolean).join('\n\n');
    case 'magicitem':
      return [`${o.category?.name ?? ''}, ${o.rarity?.name ?? ''}${o.requires_attunement ? ' (requires attunement)' : ''}`, o.desc].join('\n\n');
    default:
      return String(o.desc ?? '');
  }
}
```

- [ ] **Step 6: Run to verify they pass**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: PASS. If the speed line prints `climb` and `swim` in another order, match the order in `speed()`.

- [ ] **Step 7: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): statblocks, citations and attribution for rules"
```

---

### Task 3: Importer

**Files:**
- Create: `packages/ai/src/rules/open5e.ts`
- Test: `packages/ai/test/rules.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
import { importDocument, refreshDocuments } from '../src/rules/open5e.js';
import { fakeOpen5e } from './fixtures/open5e.js';

describe('import', () => {
  it('lists books, enables only SRD 5.2 by default, and imports every page of a book', async () => {
    const db = await rulesDb();
    const log: string[] = [];
    const fetch = fakeOpen5e(log);
    await refreshDocuments(db, fetch);
    expect((await listDocuments(db)).map((d) => [d.key, d.enabled])).toEqual([['srd-2024', true], ['tob', false]]);
    const progress: string[] = [];
    await importDocument(db, fetch, 'srd-2024', (p) => progress.push(p));
    expect(log).toContain('creatures/?document__key=srd-2024&format=json&limit=200&page=2');
    const rows = await db.all<{ id: string; kind: string; cr: number | null }>('SELECT id, kind, cr FROM entries ORDER BY id');
    expect(rows.map((r) => r.id)).toEqual(['srd-2024_cloak-of-elvenkind', 'srd-2024_goblin-warrior', 'srd-2024_grappled', 'srd-2024_grappling', 'srd-2024_gray-ooze']);
    expect(progress.at(-1)).toBe('5 entries');
    expect((await listDocuments(db))[0]!.fetched).toBeGreaterThan(0);

    // A second import replaces the book; a failing one leaves it untouched.
    await importDocument(db, fetch, 'srd-2024');
    expect((await db.all('SELECT id FROM entries')).length).toBe(5);
    await expect(importDocument(db, async () => { throw new Error('offline'); }, 'srd-2024')).rejects.toThrow('offline');
    expect((await db.all('SELECT id FROM entries')).length).toBe(5);
    await db.close();
  });

  it('refuses next links that leave the Open5e API', async () => {
    const db = await rulesDb();
    await refreshDocuments(db, fakeOpen5e());
    const evil = async (path: string) =>
      JSON.stringify({ results: [], next: path.startsWith('creatures') ? 'https://evil.example/v2/creatures/?page=2' : null });
    await expect(importDocument(db, evil, 'srd-2024')).rejects.toThrow('Unexpected');
    await db.close();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/rules/open5e.ts
import type { Db } from '@worldstack/storage';
import { shortName } from './attribution.js';
import { entryText } from './statblock.js';

export const API = 'https://api.open5e.com/v2/';
export const ENDPOINTS = { creature: 'creatures', spell: 'spells', item: 'items', magicitem: 'magicitems', condition: 'conditions', rule: 'rules', feat: 'feats' } as const;
export type Kind = keyof typeof ENDPOINTS;
type Fetch = (path: string) => Promise<string>;
type O = Record<string, any>;

async function* pages(fetch: Fetch, first: string): AsyncGenerator<O[]> {
  let path: string | null = first;
  while (path) {
    const page = JSON.parse(await fetch(path)) as { results?: O[]; next?: string | null };
    yield page.results ?? [];
    if (!page.next) break;
    if (!page.next.startsWith(API)) throw new Error('Unexpected link from Open5e: ' + page.next);
    path = page.next.slice(API.length);
  }
}

export async function refreshDocuments(db: Db, fetch: Fetch): Promise<void> {
  for await (const list of pages(fetch, 'documents/?limit=100&format=json'))
    for (const d of list)
      await db.run(
        `INSERT INTO documents (key, name, short, gamesystem, publisher, licenses, permalink, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET name = excluded.name, short = excluded.short, gamesystem = excluded.gamesystem,
           publisher = excluded.publisher, licenses = excluded.licenses, permalink = excluded.permalink`,
        [d.key, d.name, shortName(d.key, d.display_name ?? d.name), d.gamesystem?.key ?? '', d.publisher?.name ?? '',
          (d.licenses ?? []).map((l: O) => l.name).join(', '), d.permalink ?? '', d.key === 'srd-2024' ? 1 : 0],
      );
}

function row(kind: Kind, o: O, document: string): unknown[] {
  return [
    o.key, document, kind, o.name,
    kind === 'creature' ? o.challenge_rating ?? null : null,
    kind === 'creature' ? o.experience_points ?? null : null,
    o.type?.key ?? (kind === 'spell' ? o.school?.key ?? null : null),
    o.size?.key ?? null,
    (o.environments ?? []).map((e: O) => e.key).join(',') || null,
    o.rarity?.key ?? null,
    o.category?.key ?? null,
    JSON.stringify(o),
  ];
}

/** Downloads one book and replaces its entries in a single transaction. */
export async function importDocument(db: Db, fetch: Fetch, key: string, onProgress?: (p: string) => void): Promise<void> {
  if (!/^[a-z0-9-]{1,60}$/.test(key)) throw new Error('Invalid book');
  const rows: unknown[][] = [];
  for (const [kind, endpoint] of Object.entries(ENDPOINTS) as [Kind, string][]) {
    onProgress?.(`${endpoint}…`);
    for await (const list of pages(fetch, `${endpoint}/?document__key=${key}&format=json&limit=200`))
      for (const o of list) rows.push(row(kind, o, key));
  }
  await db.exec('BEGIN');
  try {
    await db.run('DELETE FROM rules_search WHERE id IN (SELECT id FROM entries WHERE document = ?)', [key]);
    await db.run('DELETE FROM entries WHERE document = ?', [key]);
    for (const r of rows) {
      await db.run('INSERT OR REPLACE INTO entries (id, document, kind, name, cr, xp, type, size, environments, rarity, category, json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', r as never);
      const o = JSON.parse(r[11] as string);
      await db.run('INSERT INTO rules_search (id, name, body) VALUES (?, ?, ?)', [r[0], r[3], entryText(r[2] as string, o)] as never);
    }
    await db.run('UPDATE documents SET fetched = ? WHERE key = ?', [Date.now(), key]);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
  onProgress?.(`${rows.length} entries`);
}

export async function removeDocument(db: Db, key: string): Promise<void> {
  await db.exec('BEGIN');
  try {
    await db.run('DELETE FROM rules_search WHERE id IN (SELECT id FROM entries WHERE document = ?)', [key]);
    await db.run('DELETE FROM entries WHERE document = ?', [key]);
    await db.run('UPDATE documents SET fetched = NULL, enabled = 0 WHERE key = ?', [key]);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK').catch(() => {});
    throw e;
  }
}
```

If `document__key` does not filter the `rules` endpoint (its `document` is a plain string), try `document=<key>` for that endpoint and keep whichever returns only that book.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): Open5e importer with per-book replacement"
```

---

### Task 4: Rules tools and prompt

**Files:**
- Create: `packages/ai/src/rules/tools.ts`
- Modify: `packages/ai/src/index.ts`
- Test: `packages/ai/test/rules.test.ts`

- [ ] **Step 1: Write the failing test** (append)

```ts
import { orQuery, rulesPrompt, rulesTools } from '../src/rules/tools.js';

describe('tools', () => {
  async function loaded() {
    const db = await rulesDb();
    const fetch = fakeOpen5e();
    await refreshDocuments(db, fetch);
    await importDocument(db, fetch, 'srd-2024');
    await importDocument(db, fetch, 'tob');
    const tools = rulesTools(db);
    const run = async (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);
    return { db, run };
  }

  it('makes safe OR queries', () => {
    expect(orQuery('can a "grappled" creature cast?')).toBe('"can" OR "a" OR "grappled" OR "creature" OR "cast?"');
    expect(orQuery('  ')).toBeNull();
  });

  it('searches and reads only enabled books, with citations', async () => {
    const { db, run } = await loaded();
    const hits = JSON.parse(await run('search_rules', { query: 'grappled speed' }));
    expect(hits[0]).toMatchObject({ id: 'srd-2024_grappled', cite: 'SRD 5.2 · Grappled', kind: 'condition' });
    expect(JSON.parse(await run('search_rules', { query: 'drake' }))).toEqual([]);
    expect(await run('get_rule', { id: 'srd-2024_grappling' })).toMatch(/^SRD 5\.2 · Grappling\n/);
    await expect(run('get_rule', { id: 'tob_ash-drake' })).rejects.toThrow('not in the enabled');
    await setEnabled(db, 'tob', true);
    expect(await run('get_statblock', { id: 'tob_ash-drake' })).toContain('CR 4 (1100 XP)');
    await db.close();
  });

  it('finds monsters and items by structured filters', async () => {
    const { db, run } = await loaded();
    await setEnabled(db, 'tob', true);
    const all = JSON.parse(await run('find_monsters', { cr_max: 1 }));
    expect(all.map((m: { name: string }) => m.name).sort()).toEqual(['Goblin Warrior', 'Gray Ooze']);
    expect(JSON.parse(await run('find_monsters', { environment: 'mountain' }))[0]).toMatchObject({ name: 'Ash Drake', cr: '4', xp: 1100, cite: 'Tome of Beasts · Ash Drake' });
    expect(JSON.parse(await run('find_monsters', { cr_max: 1, exclude_ids: ['srd-2024_gray-ooze'] })).map((m: { name: string }) => m.name)).toEqual(['Goblin Warrior']);
    expect(JSON.parse(await run('find_items', { rarity: 'uncommon' }))[0]).toMatchObject({ name: 'Cloak of Elvenkind', rarity: 'uncommon' });
    await expect(run('find_monsters', { cr_max: 'high' })).rejects.toThrow('cr_max must be a number');
    await db.close();
  });

  it('describes the enabled books to the model', () => {
    expect(rulesPrompt(['SRD 5.2'])).toContain('[SRD 5.2 · Grappling](rule:');
    expect(rulesPrompt([])).toContain('No rules reference is enabled');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @worldstack/ai exec vitest run test/rules.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// packages/ai/src/rules/tools.ts
import type { Db } from '@worldstack/storage';
import { arg, num, schema, str } from '../args.js';
import type { Tool } from '../types.js';
import { citation, crText } from './attribution.js';
import { entryText } from './statblock.js';

/** Any word may match; ranking prefers entries matching more words and names. */
export function orQuery(input: string): string | null {
  const terms = input.split(/\s+/).map((t) => t.replace(/["\p{Cc}]/gu, '')).filter(Boolean);
  return terms.length ? terms.map((t) => `"${t}"`).join(' OR ') : null;
}

type Row = { id: string; name: string; kind: string; document: string; docname: string; cr: number | null; xp: number | null; type: string | null; size: string | null; rarity: string | null; category: string | null; json: string };
const SELECT = `SELECT e.id, e.name, e.kind, e.document, d.name AS docname, e.cr, e.xp, e.type, e.size, e.rarity, e.category, e.json
  FROM entries e JOIN documents d ON d.key = e.document WHERE d.enabled = 1`;
const cite = (r: Row) => citation(r.document, r.docname, r.name);
const ids = (input: unknown) => {
  const list = arg<unknown[]>(input, 'exclude_ids', 'array', true) ?? [];
  return list.filter((x): x is string => typeof x === 'string').slice(0, 200);
};
const marks = (n: number) => new Array(n).fill('?').join(',');

export function rulesTools(db: Db): Tool[] {
  async function one(id: string, kind?: string): Promise<Row> {
    const [r] = await db.all<Row>(`${SELECT} AND e.id = ?${kind ? ' AND e.kind = ?' : ''}`, kind ? [id, kind] : [id]);
    if (!r) throw new Error(`${id} is not in the enabled rules. Search again, or tell the user the enabled books don't cover it.`);
    return r;
  }
  return [
    {
      name: 'search_rules',
      description: 'Search the enabled 5e rules books (rules sections, conditions, spells, creatures, items, feats). Returns ids, citations and snippets; read full text with get_rule.',
      schema: schema({
        query: str('Words to find'),
        kinds: { type: 'array', items: { type: 'string', enum: ['rule', 'condition', 'spell', 'creature', 'item', 'magicitem', 'feat'] } },
        limit: num('At most 20, default 8'),
      }, ['query']),
      async run(input) {
        const q = orQuery(arg<string>(input, 'query', 'string'));
        if (!q) return '[]';
        const kinds = (arg<string[]>(input, 'kinds', 'array', true) ?? []).filter((k) => typeof k === 'string');
        const limit = Math.min(arg<number>(input, 'limit', 'number', true) ?? 8, 20);
        const rows = await db.all<Row & { snippet: string }>(
          `SELECT e.id, e.name, e.kind, e.document, d.name AS docname, snippet(rules_search, 2, '', '', '…', 24) AS snippet
           FROM rules_search s JOIN entries e ON e.id = s.id JOIN documents d ON d.key = e.document
           WHERE rules_search MATCH ? AND d.enabled = 1${kinds.length ? ` AND e.kind IN (${marks(kinds.length)})` : ''}
           ORDER BY bm25(rules_search, 0, 5.0, 1.0) LIMIT ?`,
          [q, ...kinds, limit],
        );
        return JSON.stringify(rows.map((r) => ({ id: r.id, kind: r.kind, cite: cite(r), snippet: r.snippet })));
      },
    },
    {
      name: 'get_rule',
      description: 'Full text of one entry from search_rules, starting with its citation.',
      schema: schema({ id: str('Entry id') }, ['id']),
      async run(input) {
        const r = await one(arg<string>(input, 'id', 'string'));
        return `${cite(r)}\n${entryText(r.kind, JSON.parse(r.json)).slice(0, 8000)}`;
      },
    },
    {
      name: 'get_statblock',
      description: 'A creature statblock as plain text, starting with its citation.',
      schema: schema({ id: str('Creature id') }, ['id']),
      async run(input) {
        const r = await one(arg<string>(input, 'id', 'string'), 'creature');
        return `${cite(r)}\n${entryText('creature', JSON.parse(r.json))}`;
      },
    },
    {
      name: 'find_monsters',
      description: 'Creatures from the enabled books matching filters, in random order (call again for different picks). Types and environments are lowercase keys such as "undead", "forest", "underdark".',
      schema: schema({
        cr_min: num('Lowest challenge rating, e.g. 0.25'), cr_max: num('Highest challenge rating'),
        type: str('Creature type key'), environment: str('Environment key'), size: str('tiny, small, medium, large, huge, gargantuan'),
        exclude_ids: { type: 'array', items: { type: 'string' } }, limit: num('At most 20, default 10'),
      }),
      async run(input) {
        const where: string[] = ["e.kind = 'creature'"];
        const params: unknown[] = [];
        const min = arg<number>(input, 'cr_min', 'number', true);
        const max = arg<number>(input, 'cr_max', 'number', true);
        if (min !== undefined) where.push('e.cr >= ?'), params.push(min);
        if (max !== undefined) where.push('e.cr <= ?'), params.push(max);
        for (const key of ['type', 'size'] as const) {
          const v = arg<string>(input, key, 'string', true);
          if (v) where.push(`e.${key} = ?`), params.push(v.toLowerCase());
        }
        const env = arg<string>(input, 'environment', 'string', true);
        if (env) where.push("(',' || e.environments || ',') LIKE ?"), params.push(`%,${env.toLowerCase()},%`);
        const skip = ids(input);
        if (skip.length) where.push(`e.id NOT IN (${marks(skip.length)})`), params.push(...skip);
        const limit = Math.min(arg<number>(input, 'limit', 'number', true) ?? 10, 20);
        const rows = await db.all<Row>(`${SELECT} AND ${where.join(' AND ')} ORDER BY random() LIMIT ?`, [...params, limit] as never);
        return JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, cr: crText(r.cr ?? 0), xp: r.xp, type: r.type, size: r.size, cite: cite(r) })));
      },
    },
    {
      name: 'find_items',
      description: 'Magic items (default) or mundane items from the enabled books, by rarity and category, in random order.',
      schema: schema({
        rarity: str('common, uncommon, rare, very-rare, legendary, artifact'), category: str('Category key such as weapon, armor, wondrous-item'),
        mundane: { type: 'boolean', description: 'Search mundane items instead of magic items' },
        exclude_ids: { type: 'array', items: { type: 'string' } }, limit: num('At most 20, default 5'),
      }),
      async run(input) {
        const where = [`e.kind = ?`];
        const params: unknown[] = [arg<boolean>(input, 'mundane', 'boolean', true) ? 'item' : 'magicitem'];
        for (const key of ['rarity', 'category'] as const) {
          const v = arg<string>(input, key, 'string', true);
          if (v) where.push(`e.${key} = ?`), params.push(v.toLowerCase());
        }
        const skip = ids(input);
        if (skip.length) where.push(`e.id NOT IN (${marks(skip.length)})`), params.push(...skip);
        const limit = Math.min(arg<number>(input, 'limit', 'number', true) ?? 5, 20);
        const rows = await db.all<Row>(`${SELECT} AND ${where.join(' AND ')} ORDER BY random() LIMIT ?`, [...params, limit] as never);
        return JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, rarity: r.rarity, category: r.category, cite: cite(r) })));
      },
    },
  ];
}

export function rulesPrompt(books: string[]): string {
  if (!books.length)
    return 'No rules reference is enabled. For rules questions, say you cannot check the rules, and label any answer as general guidance, not rules as written.';
  return [
    `Rules reference: the GM enabled these open-licensed 5e books: ${books.join(', ')}.`,
    'For any rules or mechanics question, call search_rules and get_rule first and answer only from what they return. Cite every rules claim as a Markdown link with the citation and id, like [SRD 5.2 · Grappling](rule:srd-2024_grappling).',
    "If the enabled books do not cover it, say: \"This isn't in the open rules you have enabled; it may be in the Player's Handbook or Dungeon Master's Guide.\" You may then suggest a ruling, labelled **Not RAW**.",
    'Paraphrase; do not paste long passages.',
  ].join('\n');
}
```

Export from `src/index.ts`:

```ts
export * from './rules/db.js';
export * from './rules/open5e.js';
export * from './rules/attribution.js';
export * from './rules/statblock.js';
export * from './rules/tools.js';
```

- [ ] **Step 4: Run all `ai` tests and typecheck**

Run: `pnpm --filter @worldstack/ai test && pnpm --filter @worldstack/ai typecheck`
Expected: all pass. The `bm25` weights list one value per FTS column (`id`, `name`, `body`).

- [ ] **Step 5: Commit**

```bash
git add packages/ai
git commit -m "feat(ai): rules tools with citations and structured monster search"
```

---

### Task 5: Desktop: rules file path and Open5e fetch

**Files:**
- Modify: `apps/desktop/src-tauri/src/storage.rs`, `apps/desktop/src-tauri/src/main.rs`
- Create: `apps/desktop/src-tauri/src/open5e.rs`

- [ ] **Step 1: App-data path** in `storage.rs`

Add a field to `Storage`: `pub app: Option<PathBuf>,` (it derives `Default`, so it starts as `None`). At the top of `Storage::path`:

```rust
        // The shared rules database (plan 8b) lives in the app's data folder, not in a world.
        if let Some(name) = key.strip_prefix("app/") {
            if name != "rules.sqlite" {
                return Err("invalid app path".into());
            }
            let dir = self.app.as_ref().ok_or("app data unavailable")?;
            fs::create_dir_all(dir)?;
            return Ok(dir.join(name));
        }
```

In `main.rs` `setup`, after `fs::create_dir_all(&dir)?;`:

```rust
            app.state::<Mutex<Storage>>().lock().unwrap().app = Some(dir.join("rules"));
```

- [ ] **Step 2: `open5e.rs`**

```rust
// apps/desktop/src-tauri/src/open5e.rs
use std::time::Duration;

const ENDPOINTS: [&str; 8] = ["documents", "creatures", "spells", "items", "magicitems", "conditions", "rules", "feats"];

/// GET https://api.open5e.com/v2/<path>, where path is "<endpoint>/?<query>".
#[tauri::command]
pub async fn open5e(path: String) -> Result<String, String> {
    let valid = path.split_once('/').is_some_and(|(endpoint, query)| {
        ENDPOINTS.contains(&endpoint)
            && query.starts_with('?')
            && query[1..].chars().all(|c| c.is_ascii_alphanumeric() || "=&_-.,".contains(c))
    });
    if !valid {
        return Err("invalid Open5e path".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get(format!("https://api.open5e.com/v2/{path}"))
        .send()
        .await
        .map_err(|_| "Could not reach Open5e")?;
    if !res.status().is_success() {
        return Err(format!("Open5e error {}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(|_| "Download interrupted")?;
    if bytes.len() > 40 * 1024 * 1024 {
        return Err("Open5e response too large".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "Open5e sent invalid text".into())
}
```

Register: `mod open5e;` and `open5e::open5e` in `generate_handler!`.

- [ ] **Step 3: Build**

Run: `cd apps/desktop/src-tauri && cargo check`
Expected: compiles.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src-tauri
git commit -m "feat(desktop): shared rules database path and Open5e fetch"
```

---

### Task 6: Rules port and settings UI

**Files:**
- Modify: `apps/desktop/src/main.tsx`, `packages/ui/src/index.tsx`, `packages/ui/src/workspace.tsx`
- Create: `packages/ui/src/rules.tsx`
- Modify: `packages/ui/src/assistant.tsx`, `packages/ui/src/style.css`

- [ ] **Step 1: Port**

In `main.tsx`, extend the `Window` declaration with `testRules?: RulesPort;` (import `RulesPort` from `@worldstack/ai`) and add:

```ts
const rules: RulesPort | undefined = !isTauri()
  ? window.testRules
  : { open: () => platform.openDb('app/rules.sqlite'), fetch: (path) => invoke<string>('open5e', { path }) };
```

Pass `rules` to `<App>`. In `index.tsx` add `rules?: RulesPort` to `Shell` and pass it to `<Workspace>`; in `workspace.tsx` add `rules: RulesPort | undefined` to `Props`.

- [ ] **Step 2: `rules.tsx`**

```tsx
// packages/ui/src/rules.tsx
import { useEffect, useState } from 'react';
import type { Db } from '@worldstack/storage';
import {
  attribution, importDocument, listDocuments, openRules, refreshDocuments, removeDocument, rulesPrompt, rulesTools, setEnabled,
  type Extension, type RulesDocument,
} from '@worldstack/ai';
import type { Context } from './workspace.js';

let shared: Promise<Db> | undefined;
/** One connection per window. */
export function rulesDb(ctx: Context): Promise<Db> | undefined {
  if (!ctx.rules) return undefined;
  shared ??= ctx.rules.open().then(openRules);
  return shared;
}
const ON = 'rules.on';
export const rulesOn = () => localStorage.getItem(ON) !== 'false';

/** Rules tools and prompt for the assistant and MCP, or none when switched off. */
export function useRules(ctx: Context): Extension {
  const [ext, setExt] = useState<Extension>({ tools: [], prompt: [rulesPrompt([])] });
  const [version, bump] = useState(0);
  useEffect(() => {
    const on = () => bump((v) => v + 1);
    window.addEventListener('worldstack-rules', on);
    return () => window.removeEventListener('worldstack-rules', on);
  }, []);
  useEffect(() => {
    const db = rulesDb(ctx);
    if (!db || !rulesOn()) return setExt({ tools: [], prompt: [rulesPrompt([])] });
    ctx.run(async () => {
      const d = await db;
      const books = (await listDocuments(d)).filter((b) => b.enabled && b.fetched).map((b) => b.short);
      setExt(books.length ? { tools: rulesTools(d), prompt: [rulesPrompt(books)] } : { tools: [], prompt: [rulesPrompt([])] });
    });
  }, [ctx.rules, version]);
  return ext;
}

export function RulesSettings({ ctx }: { ctx: Context }) {
  const [docs, setDocs] = useState<RulesDocument[]>([]);
  const [busy, setBusy] = useState('');
  const [on, setOn] = useState(rulesOn);
  const db = rulesDb(ctx);
  const changed = () => window.dispatchEvent(new Event('worldstack-rules'));
  const reload = () => db && ctx.run(async () => setDocs(await listDocuments(await db)));
  useEffect(reload, []);
  if (!db || !ctx.rules) return null;
  const fetch = ctx.rules.fetch;
  return (
    <fieldset className="rules-settings">
      <legend>D&amp;D rules reference (Open5e)</legend>
      <label>
        <input type="checkbox" checked={on} onChange={(e) => { localStorage.setItem(ON, String(e.target.checked)); setOn(e.target.checked); changed(); }} />
        Use the D&amp;D knowledge base
      </label>
      <p>Downloaded once and kept on this computer for every world. Only open-licensed books are available; the Player's Handbook and other WotC books are not.</p>
      <button disabled={!!busy} onClick={() => ctx.run(async () => {
        setBusy('Fetching the book list…');
        try { await refreshDocuments(await db, fetch); reload(); } finally { setBusy(''); }
      })}>{docs.length ? 'Refresh book list' : 'Get the book list'}</button>
      {busy && <p role="status">{busy}</p>}
      {docs.map((d) => (
        <details key={d.key}>
          <summary>
            <input
              type="checkbox"
              aria-label={'Use ' + d.name}
              checked={d.enabled}
              disabled={!d.fetched}
              onChange={(e) => ctx.run(async () => { await setEnabled(await db, d.key, e.target.checked); reload(); changed(); })}
            />
            {d.name} <small>{d.gamesystem} · {d.licenses}</small>
            <span className="space" />
            <button disabled={!!busy} onClick={(e) => {
              e.preventDefault();
              ctx.run(async () => {
                try {
                  await importDocument(await db, fetch, d.key, (p) => setBusy(`${d.name}: ${p}`));
                  reload();
                  changed();
                } finally {
                  setBusy('');
                }
              });
            }}>{d.fetched ? 'Update' : 'Download'}</button>
            {d.fetched && (
              <button disabled={!!busy} onClick={(e) => {
                e.preventDefault();
                ctx.run(async () => { await removeDocument(await db, d.key); reload(); changed(); });
              }}>Remove</button>
            )}
          </summary>
          <small>{attribution(d)}</small>
        </details>
      ))}
    </fieldset>
  );
}
```

- [ ] **Step 3: Wire it in**

1. `assistant.tsx`: render `<RulesSettings ctx={ctx} />` at the end of `AssistantSettings` (import it from `./rules.js`).
2. `workspace.tsx`: `const rules = useRules(ctx);` after `ctx` is built; pass `extend={rules}` to `<Assistant>` and call `useMcp(ctx, rules)` instead of `useMcp(ctx)`.
3. `useMcp` captures `extend` when the server starts. Keep it current: in `useMcp`, store `extend` in a ref (`const ext = useRef(extend); ext.current = extend;`) and use `ext.current?.tools` inside the handler.

- [ ] **Step 4: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src packages/ui
git commit -m "feat(ui): rules reference settings and assistant extension"
```

---

### Task 7: Citation chips and the source viewer

**Files:**
- Modify: `packages/ui/src/assistant.tsx`, `packages/ui/src/style.css`

- [ ] **Step 1: Render citations**

In `assistant.tsx`, replace `Rich` so it also turns `[label](rule:id)` into chips:

```tsx
function Rich({ ctx, text, openRule }: { ctx: Context; text: string; openRule?: (id: string) => void }) {
  const out: React.ReactNode[] = [];
  const pattern = /\[\[([^\]]+)\]\]|\[([^\]]+)\]\(rule:([a-z0-9_-]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    out.push(text.slice(last, m.index));
    if (m[1]) {
      const target = ctx.entries.find((e) => e.name === m[1]);
      out.push(target ? <button key={m.index} className="link" onClick={() => ctx.visit(target.id)}>{m[1]}</button> : m[1]);
    } else {
      out.push(<button key={m.index} className="cite" title="Show the source" onClick={() => openRule?.(m[3]!)}>{m[2]}</button>);
    }
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}
```

- [ ] **Step 2: Source viewer**

In `Assistant`, add state `const [source, setSource] = useState<string>();` and a handler that reads the text with the same tool the model used, so the GM sees exactly what the model saw:

```tsx
  const openRule = (id: string) => {
    const tool = extend?.tools.find((t) => t.name === 'get_rule');
    if (tool) run(async () => setSource(await tool.run({ id })));
  };
```

Pass `openRule` to `<Rich>`. Render, inside the section:

```tsx
      {source && (
        <div className="source" role="dialog" aria-label="Rules source">
          <button title="Close source" onClick={() => setSource(undefined)}><Icon name="close" /></button>
          <pre>{source}</pre>
        </div>
      )}
```

Append styles:

```css
.assistant .cite {
  padding: 0 6px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.assistant .source {
  position: absolute;
  inset: 48px 8px 8px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px;
  overflow: auto;
}
.assistant .source pre { white-space: pre-wrap; font: 13px/1.45 'Lora Variable', serif; }
.rules-settings details summary { display: flex; align-items: center; gap: 6px; }
```

- [ ] **Step 3: Manual check**

Run the desktop app. Settings → World → Assistant → Rules: get the book list, download SRD 5.2 (≈330 creatures plus rules), confirm it is enabled. Ask "Can a grappled creature cast spells?" and confirm the answer cites `SRD 5.2 · Grappled` with a chip that opens the condition text. Ask about something PHB-only (for example a 2024 PHB subclass feature) and confirm the "isn't in the open rules" answer with a **Not RAW** label. Switch the knowledge base off and confirm the assistant says it cannot check the rules.

- [ ] **Step 4: Commit**

```bash
git add packages/ui
git commit -m "feat(ui): rules citation chips and source viewer"
```

---

### Task 8: End-to-end test and docs

**Files:**
- Modify: `apps/desktop/test/editor.spec.ts`, `apps/desktop/README.md`, `docs/HANDOFF.md`

- [ ] **Step 1: Fake rules port** — next to the `testAi` init script:

```ts
    const rulesPath = join(root, 'rules.sqlite');
    await page.exposeFunction('testRulesFetch', async (path: string) => {
      if (path.startsWith('documents/')) return JSON.stringify({ next: null, results: [{ key: 'srd-2024', name: 'System Reference Document 5.2', display_name: '5e 2024 Rules', gamesystem: { key: '5e-2024' }, publisher: { name: 'Wizards of the Coast' }, licenses: [{ name: 'CC-BY 4.0' }], permalink: 'https://x' }] });
      if (path.startsWith('conditions/')) return JSON.stringify({ next: null, results: [{ key: 'srd-2024_grappled', name: 'Grappled', document: { key: 'srd-2024' }, descriptions: [{ desc: "A Grappled creature's Speed is 0." }] }] });
      return JSON.stringify({ next: null, results: [] });
    });
```

and in the init script add:

```ts
      (window as any).testRules = {
        open: () => (window as any).__openRulesDb(),
        fetch: (p: string) => (window as any).testRulesFetch(p),
      };
```

`__openRulesDb` must return a `Db` backed by the test's storage bridge: reuse the same `testStorage` calls `main.tsx` makes for `platform.openDb`, with the key `rulesPath` (the test's `validate()` already accepts paths under `root`). The simplest route: in `main.tsx`, when not in Tauri, build `rules.open` as `() => platform.openDb(window.testRulesPath)` and expose `testRulesPath` from the test with `page.exposeFunction` or an init script constant.

- [ ] **Step 2: Steps** (before the assistant steps from 8a):

```ts
    await click('Settings');
    await click('Assistant');
    await click('Get the book list');
    await click('Download');
    await expect(page.getByLabel('Use System Reference Document 5.2')).toBeChecked();
    await click('Close');
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'r1', function: { name: 'search_rules', arguments: '{"query":"grappled"}' } }] }, finish_reason: 'tool_calls' }] }),
      sse({ choices: [{ delta: { content: 'Speed 0 [SRD 5.2 · Grappled](rule:srd-2024_grappled).' }, finish_reason: 'stop' }] }),
    ];
    await page.keyboard.press('Control+Space');
    await page.getByLabel('Ask the assistant').fill('Grappled?');
    await page.getByLabel('Ask the assistant').press('Enter');
    await page.locator('.assistant .cite').click();
    await expect(page.locator('.assistant .source')).toContainText("Speed is 0");
```

Adjust the Settings/Assistant navigation to match how Task 14 of 8a exposed the panel.

- [ ] **Step 3: Run**

Run: `pnpm --filter @worldstack/desktop e2e`
Expected: PASS.

- [ ] **Step 4: README** (append to the Assistant section)

```markdown
### D&D rules reference

Under **Assistant → D&D rules reference**, get the book list from Open5e and download the books you want. They are stored once on this computer for every world. Only the 2024 SRD (SRD 5.2) is switched on after its first download; switch others on per book. Rules answers cite their source as chips you can click to read the text. When the enabled books don't cover something, for example rules only in the Player's Handbook, the assistant says so and labels any suggested ruling **Not RAW**. Turn the knowledge base off with **Use the D&D knowledge base**.

SRD 5.1 and SRD 5.2 are © Wizards of the Coast LLC under CC-BY 4.0; other books are © their publishers under the licences shown with each book.
```

- [ ] **Step 5: HANDOFF** — mark 8b implemented, update test counts. Run `graphify update .` if installed.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop docs/HANDOFF.md
git commit -m "test(desktop): rules reference end to end; docs (plan 8b)"
```

---

## Self-review notes

- Spec coverage (8b): local shared index — Tasks 1, 5; download and update, per-book toggles with licence and attribution — Tasks 3, 6; master switch — Task 6; tools including structured monster and item filters — Task 4; citations and "Not RAW" — Tasks 4, 7.
- Open items for the executor: the per-page maximum (`limit=200` is safe), whether `rules` filters by `document__key`, and the exact SRD attribution wording against the SRD PDFs.
- Names used across tasks and by 8c: `openRules`, `listDocuments`, `setEnabled`, `refreshDocuments`, `importDocument`, `removeDocument`, `citation`, `crText`, `attribution`, `statblockText`, `entryText`, `orQuery`, `rulesTools`, `rulesPrompt`, `RulesPort`, `rulesDb`, `useRules`, `RulesSettings`.
