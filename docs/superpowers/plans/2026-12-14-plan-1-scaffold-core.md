# Plan 1 — Monorepo Scaffold + `core` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create the WorldStack pnpm monorepo and the `@worldstack/core` package: the pure world data model (world meta, user-defined types and fields, entities, field validation, safe type changes, link extraction, default templates) on top of Yjs, fully tested.

**Architecture:** `core` is pure TypeScript with no I/O and no UI. A world is one Yjs *index doc* (maps `meta`, `types`, `entities`) plus one Yjs *entity doc* per entity (maps `meta`, `fields`, `attention`, and an XML fragment `body`). Every function takes the docs it works on as arguments; persistence, sync and UI are later plans. Specs: `docs/superpowers/specs/2026-12-14-worldstack-foundation-design.md` §1–2 and `…-features-design.md` §A (the `gmOnly` flag and `owners`).

**Tech Stack:** Node ≥ 24, pnpm 12.29, TypeScript 7.0, Vitest 5.1, Yjs 13.6, uuid 14 (UUIDv7 ids).

---

## Where this plan sits

> Historical numbering. The [current roadmap](../../HANDOFF.md) places interactive maps (§C) and terrain generation (§D) after the desktop editor and before the Markdown mirror (Plan 7).

Phase 1 ("Core table") is split into plans that each end in working, tested software:

| Plan | Delivers |
|---|---|
| **1. Scaffold + `core`** (this plan) | Monorepo, CI, the data model |
| 2. `storage` | SQLite persistence per world folder, search/backlink index, snapshots |
| 3. Server + `sync-client` | Hocuspocus server, accounts, invites, roles and secret-doc access control, sync. Must include a whole-state validator (`validateIndex`, `validateEntityDoc`) run on every incoming update, because clients send raw Yjs updates rather than calling `core` functions; it also catches races `core` can't block locally (type deleted while an offline client used it, stale `allowedTypes`, concurrent template installs) |
| 4. `ui` + desktop shell | Tauri app, Codex design tokens, navigator, entity page with infobox, type editor, layout modes |
| 5. Markdown mirror | Two-way folder mirror |
| 6. `ai` | Tools, proposal queue, provider adapters, MCP server |
| 7. Table features | Secrets and reveals UI, sessions and run mode, party journal, player characters, notes |

## Conventions for every task

- Work from the repo root `~/Documents/WorldStack`.
- TDD: write the test, watch it fail, implement, watch it pass, commit.
- End every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Body mentions are `mention` XML elements with an `entityId` attribute; the editor in plan 4 must produce exactly that shape.

## File structure

```
package.json                 root scripts, packageManager pin
pnpm-workspace.yaml          packages/*, apps/*
tsconfig.base.json           strict shared compiler options
.github/workflows/ci.yml     install, typecheck, test on every push/PR
packages/core/
  package.json               @worldstack/core, exports src/index.ts directly (no build step)
  tsconfig.json
  src/
    schema.ts                types (FieldDef, TypeDef, IndexEntry), SCHEMA_VERSION, ValidationError, newId
    world.ts                 initWorld, getWorldMeta, worldAccess (read-only for newer schema)
    validate.ts              validateFieldValue: one rule per field kind
    convert.ts               convertValue: safe kind conversion, never guesses
    types.ts                 add/get/list types; add/rename/remove fields; changeFieldKind; removeType
    entity.ts                create/rename/remove entities; setField; orphans; attention; body
    links.ts                 extractLinks from link fields and body mentions
    templates.ts             DEFAULT_TEMPLATES + installDefaultTemplates
    index.ts                 re-exports
  test/                      one test file per source module, plus merge.test.ts
```

---

### Task 1: Toolchain and monorepo scaffold

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `packages/core/package.json`, `packages/core/tsconfig.json`

- [ ] **Step 1: Install pnpm** (Node 25+ no longer ships corepack)

Run: `npm install -g pnpm@12.29.0 && pnpm -v`

Expected: `12.29.0`

- [ ] **Step 2: Create the root files**

`package.json`:

```json
{
  "name": "worldstack",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@12.29.0",
  "engines": { "node": ">=24" },
  "scripts": {
    "test": "pnpm -r test",
    "typecheck": "pnpm -r typecheck"
  }
}
```

`pnpm-workspace.yaml`:

```yaml
packages:
  - packages/*
  - apps/*
```

`tsconfig.base.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,
    "skipLibCheck": true
  }
}
```

- [ ] **Step 3: Create the core package shell**

`packages/core/package.json`:

```json
{
  "name": "@worldstack/core",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p ."
  },
  "dependencies": {
    "uuid": "^14.0.3",
    "yjs": "^13.6.33"
  },
  "devDependencies": {
    "typescript": "^7.0.2",
    "vitest": "^5.1.2"
  }
}
```

`packages/core/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src", "test"]
}
```

- [ ] **Step 4: Ignore dependencies**

Append `node_modules/` as a new line to `.gitignore`.

- [ ] **Step 5: Install**

Run: `pnpm install`

Expected: ends with `Done in …s using pnpm v12.29.0` and creates `pnpm-lock.yaml`.

- [ ] **Step 6: Commit**

```bash
git add .gitignore package.json pnpm-workspace.yaml tsconfig.base.json pnpm-lock.yaml packages/core/package.json packages/core/tsconfig.json
git commit -m "chore: scaffold pnpm monorepo and core package"
```

---

### Task 2: Schema and world meta

**Files:**
- Create: `packages/core/src/schema.ts`
- Create: `packages/core/src/world.ts`
- Create: `packages/core/src/index.ts`
- Test: `packages/core/test/world.test.ts`

`schema.ts` holds every shared type, so later tasks only import from it.

- [ ] **Step 1: Write the failing test**

`packages/core/test/world.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SCHEMA_VERSION, getWorldMeta, initWorld, worldAccess } from '../src/index.js';

describe('world', () => {
  it('initialises meta once', () => {
    const index = new Y.Doc();
    const meta = initWorld(index, { name: 'Ashfall' });
    expect(getWorldMeta(index)).toEqual(meta);
    expect(meta.schemaVersion).toBe(SCHEMA_VERSION);
    expect(() => initWorld(index, { name: 'Again' })).toThrow('already initialised');
  });

  it('opens worlds from a newer schema read-only', () => {
    const index = new Y.Doc();
    initWorld(index, { name: 'Ashfall' });
    expect(worldAccess(index)).toBe('readwrite');
    index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    expect(worldAccess(index)).toBe('readonly');
  });
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @worldstack/core exec vitest run test/world.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/schema.ts`:

```ts
import { v7 } from 'uuid';

/** Bump when the on-disk/Yjs layout changes; newer worlds open read-only in older apps. */
export const SCHEMA_VERSION = 1;

export type FieldKind = 'text' | 'number' | 'date' | 'boolean' | 'select' | 'link' | 'image' | 'list';

export const FIELD_KINDS: readonly FieldKind[] = ['text', 'number', 'date', 'boolean', 'select', 'link', 'image', 'list'];

export interface FieldOptions {
  /** select: allowed values */
  choices?: string[];
  /** link: allow more than one target */
  many?: boolean;
  /** link: restrict targets to these type ids */
  allowedTypes?: string[];
}

export interface FieldDef {
  id: string;
  label: string;
  kind: FieldKind;
  options: FieldOptions;
  /** Value lives in the entity's GM doc (features spec §A). */
  gmOnly: boolean;
}

export interface TypeDef {
  id: string;
  name: string;
  icon: string;
  color: string;
  fields: FieldDef[];
}

export interface IndexEntry {
  id: string;
  typeId: string;
  name: string;
  updated: number;
  owners: string[];
}

export type NewFieldDef = Omit<FieldDef, 'id' | 'options' | 'gmOnly'> & Partial<Pick<FieldDef, 'options' | 'gmOnly'>>;
export type NewTypeDef = Omit<TypeDef, 'id' | 'fields'> & { fields: NewFieldDef[] };

export class ValidationError extends Error {
  override name = 'ValidationError';
}

export const newId = (): string => v7();
```

`packages/core/src/world.ts`:

```ts
import type * as Y from 'yjs';
import { SCHEMA_VERSION, newId } from './schema.js';

export interface WorldMeta {
  id: string;
  name: string;
  description: string;
  created: number;
  schemaVersion: number;
}

export function initWorld(index: Y.Doc, opts: { name: string; description?: string }): WorldMeta {
  const meta = index.getMap<unknown>('meta');
  if (meta.has('id')) throw new Error('World already initialised');
  const world: WorldMeta = {
    id: newId(),
    name: opts.name,
    description: opts.description ?? '',
    created: Date.now(),
    schemaVersion: SCHEMA_VERSION,
  };
  index.transact(() => {
    for (const [k, v] of Object.entries(world)) meta.set(k, v);
  });
  return world;
}

export function getWorldMeta(index: Y.Doc): WorldMeta {
  const meta = index.getMap<unknown>('meta');
  if (!meta.has('id')) throw new Error('World not initialised');
  return meta.toJSON() as WorldMeta;
}

/** A world written by a newer WorldStack must not be edited by older code. */
export function worldAccess(index: Y.Doc): 'readwrite' | 'readonly' {
  return getWorldMeta(index).schemaVersion > SCHEMA_VERSION ? 'readonly' : 'readwrite';
}
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
```

- [ ] **Step 4: Run typecheck and tests, confirm they pass**

Run: `pnpm typecheck && pnpm test`

Expected: `tsc` prints no errors; Vitest reports **2 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core): world meta and schema version gate"
```

---

### Task 3: Field validation and safe conversion

**Files:**
- Create: `packages/core/src/validate.ts`
- Create: `packages/core/src/convert.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/values.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/values.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { convertValue, validateFieldValue } from '../src/index.js';
import type { FieldDef, FieldKind, FieldOptions } from '../src/index.js';

const f = (kind: FieldKind, options: FieldOptions = {}): FieldDef => ({ id: 'f', label: 'F', kind, options, gmOnly: false });
const HASH = 'a'.repeat(64);

describe('validateFieldValue', () => {
  it.each([
    [f('text'), 'hi'],
    [f('date'), 'Year 312'],
    [f('number'), 3.5],
    [f('boolean'), false],
    [f('select', { choices: ['A', 'B'] }), 'B'],
    [f('link'), ['e1']],
    [f('link', { many: true }), ['e1', 'e2']],
    [f('image'), HASH],
    [f('list'), ['x', 'y']],
    [f('number'), null],
  ])('accepts %j = %j', (field, value) => {
    expect(validateFieldValue(field, value)).toBeNull();
  });

  it.each([
    [f('text'), 3],
    [f('number'), Number.NaN],
    [f('number'), '3'],
    [f('boolean'), 'true'],
    [f('select', { choices: ['A'] }), 'C'],
    [f('link'), ['e1', 'e2']],
    [f('link'), 'e1'],
    [f('image'), 'not-a-hash'],
    [f('list'), [1]],
  ])('rejects %j = %j', (field, value) => {
    expect(validateFieldValue(field, value)).not.toBeNull();
  });
});

describe('convertValue', () => {
  it.each([
    ['number', 42, f('text'), '42'],
    ['text', ' 7 ', f('number'), 7],
    ['text', 'yes', f('boolean'), true],
    ['text', 'B', f('select', { choices: ['A', 'B'] }), 'B'],
    ['text', 'a, b, ,c', f('list'), ['a', 'b', 'c']],
    ['list', ['a', 'b'], f('text'), 'a, b'],
    ['link', ['e1'], f('link', { many: true }), ['e1']],
  ] as const)('converts %s %j', (from, value, to, expected) => {
    expect(convertValue(value, from, to)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ['text', 'seven', f('number')],
    ['text', 'maybe', f('boolean')],
    ['text', 'C', f('select', { choices: ['A'] })],
    ['link', ['e1'], f('text')],
    ['text', 'e1', f('link')],
    ['image', HASH, f('text')],
    ['link', ['e1', 'e2'], f('link')],
  ] as const)('refuses %s %j', (from, value, to) => {
    expect(convertValue(value, from, to)).toEqual({ ok: false });
  });
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @worldstack/core exec vitest run test/values.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/validate.ts`:

```ts
import type { FieldDef } from './schema.js';

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Returns an error message, or null when `value` is valid for `field`. `null` always clears a field. */
export function validateFieldValue(field: FieldDef, value: unknown): string | null {
  if (value === null) return null;
  switch (field.kind) {
    case 'text':
    case 'date': // plain text until calendars (features spec §E)
      return typeof value === 'string' ? null : 'must be text';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a finite number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'select':
      return typeof value === 'string' && (field.options.choices ?? []).includes(value)
        ? null
        : `must be one of: ${(field.options.choices ?? []).join(', ')}`;
    case 'link':
      if (!isStringArray(value)) return 'must be a list of entity ids';
      return !field.options.many && value.length > 1 ? 'allows only one link' : null;
    case 'image':
      return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? null : 'must be an asset sha256 hash';
    case 'list':
      return isStringArray(value) ? null : 'must be a list of text';
  }
}
```

`packages/core/src/convert.ts`:

```ts
import type { FieldDef } from './schema.js';
import { validateFieldValue } from './validate.js';

export type Conversion = { ok: true; value: unknown } | { ok: false };

const toText = (v: unknown): string | undefined => {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join(', ');
  return undefined;
};

/**
 * Convert a stored value to fit `to`. Never guesses: anything ambiguous returns { ok: false },
 * and the caller keeps the original value and flags it (foundation spec §2).
 */
export function convertValue(value: unknown, fromKind: FieldDef['kind'], to: FieldDef): Conversion {
  if (value === null || value === undefined) return { ok: true, value: null };
  // link and image hold ids/hashes that mean nothing as other kinds, and vice versa
  if ((fromKind === 'link' || fromKind === 'image' || to.kind === 'link' || to.kind === 'image') && fromKind !== to.kind) {
    return { ok: false };
  }
  let out: unknown;
  switch (to.kind) {
    case 'text':
    case 'date':
      out = toText(value);
      break;
    case 'number': {
      const s = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
      out = s === '' ? undefined : Number(s);
      break;
    }
    case 'boolean': {
      const s = String(value).trim().toLowerCase();
      out = ['true', 'yes', '1'].includes(s) ? true : ['false', 'no', '0'].includes(s) ? false : undefined;
      break;
    }
    case 'select':
      out = toText(value);
      break;
    case 'list':
      out = Array.isArray(value)
        ? value
        : (toText(value) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      break;
    default:
      out = value; // link → link, image → image
  }
  return out !== undefined && validateFieldValue(to, out) === null ? { ok: true, value: out } : { ok: false };
}
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
export * from './validate.js';
export * from './convert.js';
```

- [ ] **Step 4: Run typecheck and tests, confirm they pass**

Run: `pnpm typecheck && pnpm test`

Expected: `tsc` prints no errors; Vitest reports **35 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core): field value validation and kind conversion"
```

---

### Task 4: Types and entities

**Files:**
- Create: `packages/core/src/types.ts`
- Create: `packages/core/src/entity.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/types.test.ts`
- Test: `packages/core/test/entity.test.ts`

These two modules are one task because their tests exercise each other (type changes need entities to convert; entities need types to validate).

- [ ] **Step 1: Write the failing tests**

`packages/core/test/types.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, addField, addType, attentionFields, changeFieldKind, createEntity,
  getFieldValues, getType, listTypes, orphanFields, removeEntity, removeField,
  removeType, renameField, setField,
} from '../src/index.js';

let index: Y.Doc;
beforeEach(() => {
  index = new Y.Doc();
});

describe('types', () => {
  it('adds a type with fields and reads it back', () => {
    const t = addType(index, { name: 'Spell', icon: 'sparkles', color: '#000', fields: [{ label: 'Level', kind: 'number' }] });
    expect(getType(index, t.id)).toEqual(t);
    expect(t.fields[0]).toMatchObject({ label: 'Level', kind: 'number', options: {}, gmOnly: false });
  });

  it('rejects bad definitions without touching the doc', () => {
    expect(() => addType(index, { name: ' ', icon: '', color: '', fields: [] })).toThrow(ValidationError);
    expect(() =>
      addType(index, { name: 'X', icon: '', color: '', fields: [{ label: 'S', kind: 'select' }] }),
    ).toThrow('at least one choice');
    expect(listTypes(index)).toEqual([]);
  });

  it('rename keeps values because they are keyed by field id', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'number' }] });
    const { doc } = createEntity(index, t.id, 'Fireball');
    setField(index, doc, t.fields[0]!.id, 3);
    renameField(index, t.id, t.fields[0]!.id, 'Circle');
    expect(getType(index, t.id)!.fields[0]!.label).toBe('Circle');
    expect(getFieldValues(doc)).toEqual({ [t.fields[0]!.id]: 3 });
  });

  it('remove keeps the value as an orphan', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'number' }] });
    const { doc } = createEntity(index, t.id, 'Fireball');
    const fieldId = t.fields[0]!.id;
    setField(index, doc, fieldId, 3);
    removeField(index, t.id, fieldId);
    expect(getType(index, t.id)!.fields).toEqual([]);
    expect(orphanFields(index, doc)).toEqual({ [fieldId]: 3 });
  });

  it('kind change converts what it can and flags the rest without overwriting', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [{ label: 'Level', kind: 'text' }] });
    const fieldId = t.fields[0]!.id;
    const a = createEntity(index, t.id, 'Fireball').doc;
    const b = createEntity(index, t.id, 'Wish').doc;
    setField(index, a, fieldId, '3');
    setField(index, b, fieldId, 'ninth');
    const result = changeFieldKind(index, t.id, fieldId, 'number', {}, [a, b]);
    expect(result).toEqual({ converted: 1, flagged: 1 });
    expect(getFieldValues(a)[fieldId]).toBe(3);
    expect(getFieldValues(b)[fieldId]).toBe('ninth');
    expect(attentionFields(b)[fieldId]).toMatch(/Could not convert/);
    setField(index, b, fieldId, 9); // fixing the value clears the flag
    expect(attentionFields(b)).toEqual({});
  });

  it('blocks deleting a type that is in use', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [] });
    const { entry } = createEntity(index, t.id, 'Fireball');
    expect(() => removeType(index, t.id)).toThrow('still used');
    removeEntity(index, entry.id);
    removeType(index, t.id);
    expect(getType(index, t.id)).toBeUndefined();
  });

  it('addField appends a field', () => {
    const t = addType(index, { name: 'Spell', icon: '', color: '', fields: [] });
    const f = addField(index, t.id, { label: 'School', kind: 'select', options: { choices: ['Fire'] } });
    expect(getType(index, t.id)!.fields).toEqual([f]);
  });
});
```

`packages/core/test/entity.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ValidationError, addType, createEntity, entityMeta, getEntry, getFieldValues, listEntries, renameEntity,
  setField,
} from '../src/index.js';
import type { TypeDef } from '../src/index.js';

let index: Y.Doc;
let person: TypeDef;
let place: TypeDef;
beforeEach(() => {
  index = new Y.Doc();
  place = addType(index, { name: 'Location', icon: '', color: '', fields: [] });
  person = addType(index, {
    name: 'Character', icon: '', color: '',
    fields: [
      { label: 'Home', kind: 'link', options: { allowedTypes: [] } }, // empty = any type
      { label: 'Allies', kind: 'link', options: { many: true } },
      { label: 'Age', kind: 'number' },
    ],
  });
});

const fid = (label: string) => person.fields.find((f) => f.label === label)!.id;

describe('entities', () => {
  it('creates matching index entry and doc', () => {
    const { entry, doc } = createEntity(index, person.id, ' Aria Varn ');
    expect(entry).toMatchObject({ typeId: person.id, name: 'Aria Varn', owners: [] });
    expect(entityMeta(doc)).toEqual({ id: entry.id, typeId: person.id, name: 'Aria Varn' });
    expect(listEntries(index, person.id)).toHaveLength(1);
    expect(listEntries(index, place.id)).toHaveLength(0);
  });

  it('rename updates both the index entry and the doc', () => {
    const { entry, doc } = createEntity(index, person.id, 'Aria');
    renameEntity(index, doc, 'Aria Varn');
    expect(getEntry(index, entry.id)!.name).toBe('Aria Varn');
    expect(entityMeta(doc).name).toBe('Aria Varn');
  });

  it('validates field values and clears with null', () => {
    const { doc } = createEntity(index, person.id, 'Aria');
    expect(() => setField(index, doc, fid('Age'), 'old')).toThrow(ValidationError);
    expect(() => setField(index, doc, 'nope', 1)).toThrow('Unknown field');
    setField(index, doc, fid('Age'), 30);
    expect(getFieldValues(doc)).toEqual({ [fid('Age')]: 30 });
    setField(index, doc, fid('Age'), null);
    expect(getFieldValues(doc)).toEqual({});
  });

  it('enforces allowed link target types', () => {
    const t = addType(index, { name: 'NPC', icon: '', color: '', fields: [{ label: 'Home', kind: 'link', options: { allowedTypes: [place.id] } }] });
    const portSel = createEntity(index, place.id, 'Port Sel').entry;
    const other = createEntity(index, t.id, 'Corin').entry;
    const { doc } = createEntity(index, t.id, 'Aria');
    setField(index, doc, t.fields[0]!.id, [portSel.id]);
    expect(() => setField(index, doc, t.fields[0]!.id, [other.id])).toThrow('not an allowed type');
    expect(() => setField(index, doc, t.fields[0]!.id, ['missing'])).toThrow('unknown entity');
  });
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @worldstack/core exec vitest run test/types.test.ts test/entity.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/types.ts`:

```ts
import * as Y from 'yjs';
import { convertValue } from './convert.js';
import { FIELD_KINDS, ValidationError, newId } from './schema.js';
import type { FieldDef, FieldKind, FieldOptions, NewFieldDef, NewTypeDef, TypeDef } from './schema.js';

type YMap = Y.Map<unknown>;

const typesOf = (index: Y.Doc) => index.getMap<YMap>('types');
const fieldsOf = (t: YMap) => t.get('fields') as Y.Array<YMap>;

function readField(f: YMap): FieldDef {
  return {
    id: f.get('id') as string,
    label: f.get('label') as string,
    kind: f.get('kind') as FieldKind,
    options: (f.get('options') ?? {}) as FieldOptions,
    gmOnly: f.get('gmOnly') === true,
  };
}

function readType(t: YMap): TypeDef {
  return {
    id: t.get('id') as string,
    name: t.get('name') as string,
    icon: t.get('icon') as string,
    color: t.get('color') as string,
    fields: fieldsOf(t).toArray().map(readField),
  };
}

function checkField(kind: FieldKind, label: string, options: FieldOptions): void {
  if (!FIELD_KINDS.includes(kind)) throw new ValidationError(`Unknown field kind: ${String(kind)}`);
  if (!label.trim()) throw new ValidationError('Field label is required');
  if (kind === 'select' && !(options.choices && options.choices.length > 0)) {
    throw new ValidationError('Select fields need at least one choice');
  }
}

function makeField(def: NewFieldDef): YMap {
  const options = def.options ?? {};
  checkField(def.kind, def.label, options);
  const f = new Y.Map<unknown>();
  f.set('id', newId());
  f.set('label', def.label.trim());
  f.set('kind', def.kind);
  f.set('options', options);
  f.set('gmOnly', def.gmOnly ?? false);
  return f;
}

function typeMap(index: Y.Doc, typeId: string): YMap {
  const t = typesOf(index).get(typeId);
  if (!t) throw new ValidationError(`Unknown type: ${typeId}`);
  return t;
}

function fieldMap(index: Y.Doc, typeId: string, fieldId: string): YMap {
  const f = fieldsOf(typeMap(index, typeId)).toArray().find((m) => m.get('id') === fieldId);
  if (!f) throw new ValidationError(`Unknown field: ${fieldId}`);
  return f;
}

export function addType(index: Y.Doc, def: NewTypeDef): TypeDef {
  if (!def.name.trim()) throw new ValidationError('Type name is required');
  const fields = def.fields.map(makeField); // validate before touching the doc
  const t = new Y.Map<unknown>();
  const id = newId();
  index.transact(() => {
    typesOf(index).set(id, t);
    t.set('id', id);
    t.set('name', def.name.trim());
    t.set('icon', def.icon);
    t.set('color', def.color);
    const arr = new Y.Array<YMap>();
    t.set('fields', arr);
    arr.push(fields);
  });
  return readType(t);
}

export function getType(index: Y.Doc, typeId: string): TypeDef | undefined {
  const t = typesOf(index).get(typeId);
  return t ? readType(t) : undefined;
}

export function listTypes(index: Y.Doc): TypeDef[] {
  return [...typesOf(index).values()].map(readType);
}

export function addField(index: Y.Doc, typeId: string, def: NewFieldDef): FieldDef {
  const t = typeMap(index, typeId);
  const f = makeField(def);
  index.transact(() => fieldsOf(t).push([f]));
  return readField(f);
}

/** Rename only changes the label; values are keyed by field id. */
export function renameField(index: Y.Doc, typeId: string, fieldId: string, label: string): void {
  if (!label.trim()) throw new ValidationError('Field label is required');
  fieldMap(index, typeId, fieldId).set('label', label.trim());
}

/** Removes the definition only. Values stay in entity docs as orphans for manual cleanup. */
export function removeField(index: Y.Doc, typeId: string, fieldId: string): void {
  const arr = fieldsOf(typeMap(index, typeId));
  const i = arr.toArray().findIndex((m) => m.get('id') === fieldId);
  if (i < 0) throw new ValidationError(`Unknown field: ${fieldId}`);
  arr.delete(i, 1);
}

/**
 * Change a field's kind. `entityDocs` must contain every entity doc of this type: convertible values
 * are converted, the rest are kept unchanged and flagged in the doc's `attention` map.
 */
export function changeFieldKind(
  index: Y.Doc,
  typeId: string,
  fieldId: string,
  kind: FieldKind,
  options: FieldOptions,
  entityDocs: Y.Doc[],
): { converted: number; flagged: number } {
  const f = fieldMap(index, typeId, fieldId);
  const before = readField(f);
  checkField(kind, before.label, options);
  const after: FieldDef = { ...before, kind, options };
  let converted = 0;
  let flagged = 0;
  for (const doc of entityDocs) {
    if (doc.getMap('meta').get('typeId') !== typeId) continue;
    const values = doc.getMap<unknown>('fields');
    if (!values.has(fieldId)) continue;
    const r = convertValue(values.get(fieldId), before.kind, after);
    doc.transact(() => {
      if (r.ok) {
        values.set(fieldId, r.value);
        doc.getMap('attention').delete(fieldId);
        converted++;
      } else {
        doc.getMap('attention').set(fieldId, `Could not convert ${before.kind} to ${kind}; original value kept`);
        flagged++;
      }
    });
  }
  index.transact(() => {
    f.set('kind', kind);
    f.set('options', options);
  });
  return { converted, flagged };
}

/** Blocked while any entity still uses the type. */
export function removeType(index: Y.Doc, typeId: string): void {
  typeMap(index, typeId);
  const inUse = [...index.getMap<YMap>('entities').values()].some((e) => e.get('typeId') === typeId);
  if (inUse) throw new ValidationError('Type is still used by entities; move or delete them first');
  typesOf(index).delete(typeId);
}
```

`packages/core/src/entity.ts`:

```ts
import * as Y from 'yjs';
import { ValidationError, newId } from './schema.js';
import type { IndexEntry } from './schema.js';
import { getType } from './types.js';
import { validateFieldValue } from './validate.js';

type YMap = Y.Map<unknown>;

const entriesOf = (index: Y.Doc) => index.getMap<YMap>('entities');

function readEntry(id: string, e: YMap): IndexEntry {
  return {
    id,
    typeId: e.get('typeId') as string,
    name: e.get('name') as string,
    updated: e.get('updated') as number,
    owners: (e.get('owners') ?? []) as string[],
  };
}

export interface EntityMeta {
  id: string;
  typeId: string;
  name: string;
}

export function entityMeta(doc: Y.Doc): EntityMeta {
  return doc.getMap('meta').toJSON() as EntityMeta;
}

/** Creates the index entry and a fresh entity doc. The caller persists the doc (storage package). */
export function createEntity(index: Y.Doc, typeId: string, name: string): { entry: IndexEntry; doc: Y.Doc } {
  if (!getType(index, typeId)) throw new ValidationError(`Unknown type: ${typeId}`);
  if (!name.trim()) throw new ValidationError('Entity name is required');
  const id = newId();
  const doc = new Y.Doc();
  doc.transact(() => {
    const meta = doc.getMap<unknown>('meta');
    meta.set('id', id);
    meta.set('typeId', typeId);
    meta.set('name', name.trim());
  });
  const e = new Y.Map<unknown>();
  index.transact(() => {
    entriesOf(index).set(id, e);
    e.set('typeId', typeId);
    e.set('name', name.trim());
    e.set('updated', Date.now());
    e.set('owners', []);
  });
  return { entry: readEntry(id, e), doc };
}

export function getEntry(index: Y.Doc, id: string): IndexEntry | undefined {
  const e = entriesOf(index).get(id);
  return e ? readEntry(id, e) : undefined;
}

export function listEntries(index: Y.Doc, typeId?: string): IndexEntry[] {
  return [...entriesOf(index).entries()]
    .map(([id, e]) => readEntry(id, e))
    .filter((e) => typeId === undefined || e.typeId === typeId);
}

/** Removes the index entry. Deleting or trashing the entity doc itself is the storage layer's job. */
export function removeEntity(index: Y.Doc, id: string): void {
  entriesOf(index).delete(id);
}

function touch(index: Y.Doc, id: string): void {
  entriesOf(index).get(id)?.set('updated', Date.now());
}

/** Name lives in both the index entry and the entity doc; always change it here. */
export function renameEntity(index: Y.Doc, doc: Y.Doc, name: string): void {
  if (!name.trim()) throw new ValidationError('Entity name is required');
  const { id } = entityMeta(doc);
  const e = entriesOf(index).get(id);
  if (!e) throw new ValidationError(`Entity not in index: ${id}`);
  doc.getMap('meta').set('name', name.trim());
  index.transact(() => {
    e.set('name', name.trim());
    e.set('updated', Date.now());
  });
}

export function setField(index: Y.Doc, doc: Y.Doc, fieldId: string, value: unknown): void {
  const { id, typeId } = entityMeta(doc);
  const field = getType(index, typeId)?.fields.find((f) => f.id === fieldId);
  if (!field) throw new ValidationError(`Unknown field: ${fieldId}`);
  const err = validateFieldValue(field, value);
  if (err) throw new ValidationError(`${field.label} ${err}`);
  if (field.kind === 'link' && field.options.allowedTypes?.length && Array.isArray(value)) {
    for (const target of value as string[]) {
      const t = getEntry(index, target);
      if (!t) throw new ValidationError(`${field.label}: unknown entity ${target}`);
      if (!field.options.allowedTypes.includes(t.typeId)) {
        throw new ValidationError(`${field.label}: ${t.name} is not an allowed type`);
      }
    }
  }
  doc.transact(() => {
    const values = doc.getMap<unknown>('fields');
    if (value === null) values.delete(fieldId);
    else values.set(fieldId, value);
    doc.getMap('attention').delete(fieldId);
  });
  touch(index, id);
}

export function getFieldValues(doc: Y.Doc): Record<string, unknown> {
  return doc.getMap('fields').toJSON();
}

/** Values whose field definition was removed from the type. */
export function orphanFields(index: Y.Doc, doc: Y.Doc): Record<string, unknown> {
  const known = new Set(getType(index, entityMeta(doc).typeId)?.fields.map((f) => f.id) ?? []);
  return Object.fromEntries(Object.entries(getFieldValues(doc)).filter(([k]) => !known.has(k)));
}

/** fieldId → reason, for values that need the user's attention (e.g. failed kind conversion). */
export function attentionFields(doc: Y.Doc): Record<string, string> {
  return doc.getMap('attention').toJSON() as Record<string, string>;
}

/** Rich-text body (ProseMirror/TipTap via y-prosemirror). Mentions are `mention` elements with an `entityId` attribute. */
export function entityBody(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment('body');
}
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
export * from './validate.js';
export * from './convert.js';
export * from './types.js';
export * from './entity.js';
```

- [ ] **Step 4: Run typecheck and tests, confirm they pass**

Run: `pnpm typecheck && pnpm test`

Expected: `tsc` prints no errors; Vitest reports **46 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core): user-defined types, fields and entities"
```

---

### Task 5: Link extraction

**Files:**
- Create: `packages/core/src/links.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/links.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/links.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { addType, createEntity, entityBody, extractLinks, setField } from '../src/index.js';
import type { TypeDef } from '../src/index.js';

let index: Y.Doc;
let person: TypeDef;
let place: TypeDef;
beforeEach(() => {
  index = new Y.Doc();
  place = addType(index, { name: 'Location', icon: '', color: '', fields: [] });
  person = addType(index, {
    name: 'Character', icon: '', color: '',
    fields: [
      { label: 'Home', kind: 'link', options: { allowedTypes: [] } }, // empty = any type
      { label: 'Allies', kind: 'link', options: { many: true } },
    ],
  });
});

const fid = (label: string) => person.fields.find((f) => f.label === label)!.id;

describe('extractLinks', () => {
  it('extracts links from link fields and body mentions, excluding itself', () => {
    const corin = createEntity(index, person.id, 'Corin').entry;
    const mara = createEntity(index, person.id, 'Mara').entry;
    const portSel = createEntity(index, place.id, 'Port Sel').entry;
    const { entry, doc } = createEntity(index, person.id, 'Aria');
    setField(index, doc, fid('Home'), [portSel.id]); // empty allowedTypes accepts any type
    setField(index, doc, fid('Allies'), [corin.id, entry.id]);
    const p = new Y.XmlElement('paragraph');
    const m = new Y.XmlElement('mention');
    m.setAttribute('entityId', portSel.id);
    const nested = new Y.XmlElement('mention');
    nested.setAttribute('entityId', mara.id);
    p.insert(0, [new Y.XmlText('Born in '), m]);
    const quote = new Y.XmlElement('blockquote');
    quote.insert(0, [nested]);
    entityBody(doc).insert(0, [p, quote]);
    expect(extractLinks(index, doc).sort()).toEqual([corin.id, mara.id, portSel.id].sort());
  });
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @worldstack/core exec vitest run test/links.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/links.ts`:

```ts
import * as Y from 'yjs';
import { entityBody, entityMeta } from './entity.js';
import { getType } from './types.js';

/** Every entity this one points at: `link` field values plus body mentions. Backlinks are derived from this by storage. */
export function extractLinks(index: Y.Doc, doc: Y.Doc): string[] {
  const { id, typeId } = entityMeta(doc);
  const out = new Set<string>();
  const values = doc.getMap<unknown>('fields');
  for (const f of getType(index, typeId)?.fields ?? []) {
    if (f.kind !== 'link') continue;
    const v = values.get(f.id);
    if (Array.isArray(v)) for (const t of v) if (typeof t === 'string') out.add(t);
  }
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'mention') {
        const t = child.getAttribute('entityId');
        if (typeof t === 'string') out.add(t);
      }
      walk(child);
    }
  };
  walk(entityBody(doc));
  out.delete(id);
  return [...out];
}
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
export * from './validate.js';
export * from './convert.js';
export * from './types.js';
export * from './entity.js';
export * from './links.js';
```

- [ ] **Step 4: Run typecheck and tests, confirm they pass**

Run: `pnpm typecheck && pnpm test`

Expected: `tsc` prints no errors; Vitest reports **47 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core): extract links from fields and body mentions"
```

---

### Task 6: Default templates

**Files:**
- Create: `packages/core/src/templates.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/templates.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/templates.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { DEFAULT_TEMPLATES, installDefaultTemplates, listTypes } from '../src/index.js';

describe('default templates', () => {
  it('installs every template as a valid type', () => {
    const index = new Y.Doc();
    const types = installDefaultTemplates(index);
    expect(types.map((t) => t.name)).toEqual(DEFAULT_TEMPLATES.map((t) => t.name));
    expect(listTypes(index)).toHaveLength(DEFAULT_TEMPLATES.length);
  });
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `pnpm --filter @worldstack/core exec vitest run test/templates.test.ts`

Expected: FAIL. The new names aren't exported yet, so Vitest reports module-not-found, a missing export, or `… is not a function`.

- [ ] **Step 3: Implement**

`packages/core/src/templates.ts`:

```ts
import type * as Y from 'yjs';
import type { NewTypeDef, TypeDef } from './schema.js';
import { addType } from './types.js';

export const DEFAULT_TEMPLATES: readonly NewTypeDef[] = [
  {
    name: 'Character', icon: 'user', color: '#9a2f1f',
    fields: [
      { label: 'Portrait', kind: 'image' },
      { label: 'Title', kind: 'text' },
      { label: 'Faction', kind: 'link', options: { many: true } },
      { label: 'Home', kind: 'link' },
      { label: 'Born', kind: 'date' },
      { label: 'Status', kind: 'select', options: { choices: ['Alive', 'Dead', 'Unknown'] } },
    ],
  },
  {
    name: 'Location', icon: 'map-pin', color: '#6b7a3a',
    fields: [
      { label: 'Image', kind: 'image' },
      { label: 'Region', kind: 'link' },
      { label: 'Ruler', kind: 'link' },
      { label: 'Population', kind: 'number' },
    ],
  },
  {
    name: 'Faction', icon: 'shield', color: '#2c4a8c',
    fields: [
      { label: 'Emblem', kind: 'image' },
      { label: 'Leader', kind: 'link' },
      { label: 'Headquarters', kind: 'link' },
      { label: 'Goals', kind: 'list' },
    ],
  },
  {
    name: 'Item', icon: 'gem', color: '#b8964f',
    fields: [
      { label: 'Image', kind: 'image' },
      { label: 'Owner', kind: 'link' },
      { label: 'Location', kind: 'link' },
      { label: 'Rarity', kind: 'select', options: { choices: ['Common', 'Uncommon', 'Rare', 'Legendary'] } },
    ],
  },
  {
    name: 'Event', icon: 'calendar', color: '#7a4a8c',
    fields: [
      { label: 'Date', kind: 'date' },
      { label: 'Location', kind: 'link' },
      { label: 'Participants', kind: 'link', options: { many: true } },
    ],
  },
  { name: 'Note', icon: 'sticky-note', color: '#7a6548', fields: [] },
  {
    name: 'Chapter', icon: 'book-open', color: '#4a3d30',
    fields: [
      { label: 'Number', kind: 'number' },
      { label: 'Status', kind: 'select', options: { choices: ['Draft', 'Revised', 'Final'] } },
    ],
  },
];

export function installDefaultTemplates(index: Y.Doc): TypeDef[] {
  return DEFAULT_TEMPLATES.map((t) => addType(index, t));
}
```

Set `packages/core/src/index.ts` to:

```ts
export * from './schema.js';
export * from './world.js';
export * from './validate.js';
export * from './convert.js';
export * from './types.js';
export * from './entity.js';
export * from './links.js';
export * from './templates.js';
```

- [ ] **Step 4: Run typecheck and tests, confirm they pass**

Run: `pnpm typecheck && pnpm test`

Expected: `tsc` prints no errors; Vitest reports **48 passed**.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core): default type templates"
```

---

### Task 7: Concurrent-edit convergence

Proves the model's CRDT layout merges cleanly: two clients edit offline, exchange updates, and end identical. No new source code; if these fail, the layout in `types.ts` or `entity.ts` is wrong.

**Files:**
- Test: `packages/core/test/merge.test.ts`

- [ ] **Step 1: Write the tests**

`packages/core/test/merge.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { addType, createEntity, entityBody, getFieldValues, getType, listEntries, renameField, setField } from '../src/index.js';

/** Exchange updates both ways, like two clients reconnecting after editing offline. */
function sync(a: Y.Doc, b: Y.Doc): void {
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, ua);
  Y.applyUpdate(a, ub);
}

function clone(doc: Y.Doc): Y.Doc {
  const c = new Y.Doc();
  Y.applyUpdate(c, Y.encodeStateAsUpdate(doc));
  return c;
}

describe('concurrent edits converge', () => {
  it('index: two clients add entities and rename the same field', () => {
    const a = new Y.Doc();
    const t = addType(a, { name: 'Character', icon: '', color: '', fields: [{ label: 'Age', kind: 'number' }] });
    const b = clone(a);
    createEntity(a, t.id, 'Aria');
    createEntity(b, t.id, 'Corin');
    renameField(a, t.id, t.fields[0]!.id, 'Years');
    renameField(b, t.id, t.fields[0]!.id, 'Age (years)');
    sync(a, b);
    expect(a.getMap('entities').toJSON()).toEqual(b.getMap('entities').toJSON());
    expect(listEntries(a).map((e) => e.name).sort()).toEqual(['Aria', 'Corin']);
    expect(getType(a, t.id)).toEqual(getType(b, t.id)); // one label wins, the same on both sides
  });

  it('entity doc: different fields both survive, body text from both sides is kept', () => {
    const indexDoc = new Y.Doc();
    const t = addType(indexDoc, {
      name: 'Character', icon: '', color: '',
      fields: [{ label: 'Age', kind: 'number' }, { label: 'Title', kind: 'text' }],
    });
    const { doc: a } = createEntity(indexDoc, t.id, 'Aria');
    const b = clone(a);
    setField(indexDoc, a, t.fields[0]!.id, 30);
    setField(indexDoc, b, t.fields[1]!.id, 'Tide-Reader');
    const pa = new Y.XmlText('From A. ');
    const pb = new Y.XmlText('From B. ');
    entityBody(a).insert(0, [pa]);
    entityBody(b).insert(0, [pb]);
    sync(a, b);
    expect(getFieldValues(a)).toEqual({ [t.fields[0]!.id]: 30, [t.fields[1]!.id]: 'Tide-Reader' });
    expect(getFieldValues(a)).toEqual(getFieldValues(b));
    expect(entityBody(a).toString()).toBe(entityBody(b).toString());
    expect(entityBody(a).toString()).toContain('From A.');
    expect(entityBody(a).toString()).toContain('From B.');
  });
});
```

- [ ] **Step 2: Run them**

Run: `pnpm typecheck && pnpm test`

Expected: Vitest reports **50 passed**.

- [ ] **Step 3: Commit**

```bash
git add packages/core/test/merge.test.ts
git commit -m "test(core): concurrent edits converge"
```

---

### Task 8: Continuous integration

**Files:**
- Create: `.github/workflows/ci.yml`

- [ ] **Step 1: Write the workflow**

`.github/workflows/ci.yml`:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4 # reads packageManager from package.json
      - uses: actions/setup-node@v4
        with:
          node-version: lts/*
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      - run: pnpm test
```

- [ ] **Step 2: Run the same commands locally**

Run: `pnpm install --frozen-lockfile && pnpm typecheck && pnpm test`

Expected: install makes no changes, no type errors, **50 passed**.

- [ ] **Step 3: Commit and push, then check the run**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: typecheck and test on push and PR"
```

Run: `git push && gh run watch --exit-status`

Expected: the CI run finishes green.

---

## Done when

> Post-review fixes (see git log on feat/plan-1-core) changed some signatures, e.g. `attentionFields(index, doc)` and new `syncEntry(index, doc)`, `TOUCH_INTERVAL_MS`; the code in the tasks above is the pre-review version.

- `pnpm typecheck && pnpm test` is clean with 76 passing tests (50 from the tasks + 26 from post-review fixes).
- CI is green on `main`.
- `@worldstack/core` exports: `SCHEMA_VERSION`, `FIELD_KINDS`, `ValidationError`, `newId`, `initWorld`, `getWorldMeta`, `worldAccess`, `validateFieldValue`, `convertValue`, `addType`, `getType`, `listTypes`, `addField`, `renameField`, `removeField`, `changeFieldKind`, `removeType`, `createEntity`, `getEntry`, `listEntries`, `removeEntity`, `renameEntity`, `setField`, `getFieldValues`, `orphanFields`, `attentionFields`, `entityBody`, `entityMeta`, `extractLinks`, `DEFAULT_TEMPLATES`, `installDefaultTemplates`, and the types in `schema.ts`.

## Deliberately not in this plan

- Storing GM-only field values in the GM doc: `gmOnly` is defined here; routing values to `entity/<id>/gm` belongs to plan 3 (access control) and plan 7 (reveals).
- The `proposals` map and `gm-index` doc: plan 6 and plan 3.
- Session, Map and Language types: added by the plans for those features.
